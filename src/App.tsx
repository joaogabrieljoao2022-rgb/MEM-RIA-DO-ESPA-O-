/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronLeft,
  Clock,
  Cloud,
  CloudOff,
  Contrast,
  Download,
  FileText,
  Film,
  History,
  Image as ImageIcon,
  LayoutGrid,
  Menu,
  MessageSquare,
  Mic,
  MicOff,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  auth,
  deleteImageMetaInCloud,
  ensureUserAndSpaceInCloud,
  fetchUserCloudData,
  onAuthStateChanged,
  sanitizeId,
  saveImageMetaToCloud,
  saveMessageToCloud,
  signInWithGoogle,
  signOutUser,
  testFirestoreConnection,
  updateMessageFeedbackInCloud
} from './lib/firebase';
import {
  buildLocalSpaceSvgDataUrl,
  generateImageResilient,
  pingServerHealth,
  sendChatResilient,
  transcribeAudioResilient,
  type HealthCheckResult,
  type PreferredStyle,
  type RouteMode,
  type TaskType
} from './lib/networkClient';

const MASCOT_IMG = '/src/assets/images/space_memory_mascot_1797076655479.jpg';
const STORAGE_KEY = 'space_memory_state_v2';

interface SpaceItem {
  id: string;
  name: string;
  section: 'separador' | 'mais';
}

interface ConversationMeta {
  id: string;
  spaceId: string;
  title: string;
  updatedAt: number;
}

interface ChatMessage {
  id: string;
  spaceId: string;
  conversationId: string;
  sender: 'user' | 'assistant';
  text: string;
  taskType: TaskType;
  responder: string;
  routeMode: RouteMode;
  learnedInsight?: string;
  publicRef?: string;
  imageId?: string;
  imageDataUrl?: string;
  latencyMs: number;
  feedback: 'none' | 'good' | 'bad';
  deliveryStatus: 'synced' | 'queued' | 'local';
  createdAt: number;
}

interface GalleryImage {
  id: string;
  spaceId: string;
  prompt: string;
  engine: string;
  seed: number;
  dataUrl: string;
  createdAt: number;
}

interface LearningRecord {
  id: string;
  messageId: string;
  taskType: TaskType;
  rating: 'good' | 'bad';
  topic: string;
  learnedRule: string;
  createdAt: number;
}

interface OutboxItem {
  userMessageId: string;
  spaceId: string;
  spaceName: string;
  conversationId: string;
  text: string;
}

interface PersistedState {
  spaces: SpaceItem[];
  activeSpaceId: string;
  conversations: ConversationMeta[];
  activeConversationId: string;
  messages: ChatMessage[];
  images: GalleryImage[];
  learningRecords: LearningRecord[];
  preferredStyle: PreferredStyle;
  outbox: OutboxItem[];
  highContrast: boolean;
}

const DEFAULT_SPACES: SpaceItem[] = [
  { id: 'space_memory', name: 'Space Memory', section: 'mais' },
  { id: 'conversa_principal', name: 'Conversa principal', section: 'separador' },
  { id: 'feed', name: 'Feed', section: 'separador' },
  { id: 'ideias', name: 'Ideias', section: 'separador' },
  { id: 'objetivos', name: 'Objetivos', section: 'separador' },
  { id: 'biblioteca', name: 'Biblioteca', section: 'separador' },
  { id: 'associadas', name: 'Associadas', section: 'mais' },
  { id: 'strike_war_2', name: 'Strike War Team 2 Beta', section: 'mais' },
  { id: 'strike_war', name: 'Strike War Team', section: 'mais' }
];

const INITIAL_CONVERSATION_ID = 'conv_inicial_space_memory';

function loadInitialState(): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (parsed && Array.isArray(parsed.spaces) && parsed.spaces.length > 0) {
        return {
          spaces: parsed.spaces,
          activeSpaceId: parsed.activeSpaceId || 'space_memory',
          conversations:
            Array.isArray(parsed.conversations) && parsed.conversations.length > 0
              ? parsed.conversations
              : [
                  {
                    id: INITIAL_CONVERSATION_ID,
                    spaceId: parsed.activeSpaceId || 'space_memory',
                    title: 'Conversa inicial',
                    updatedAt: Date.now()
                  }
                ],
          activeConversationId: parsed.activeConversationId || INITIAL_CONVERSATION_ID,
          messages: Array.isArray(parsed.messages) ? parsed.messages : [],
          images: Array.isArray(parsed.images) ? parsed.images : [],
          learningRecords: Array.isArray(parsed.learningRecords) ? parsed.learningRecords : [],
          preferredStyle: parsed.preferredStyle || 'equilibrado',
          outbox: Array.isArray(parsed.outbox) ? parsed.outbox : [],
          highContrast: Boolean(parsed.highContrast)
        };
      }
    }
  } catch {
    // ignore corrupted local cache
  }

  return {
    spaces: DEFAULT_SPACES,
    activeSpaceId: 'space_memory',
    conversations: [
      {
        id: INITIAL_CONVERSATION_ID,
        spaceId: 'space_memory',
        title: 'Conversa inicial',
        updatedAt: Date.now()
      }
    ],
    activeConversationId: INITIAL_CONVERSATION_ID,
    messages: [],
    images: [],
    learningRecords: [],
    preferredStyle: 'equilibrado',
    outbox: [],
    highContrast: false
  };
}

function formatShortTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '--:--';
  }
}

const TASK_LABEL: Record<TaskType, string> = {
  conversa: 'Conversa',
  codigo: 'Código',
  imagem: 'Imagem',
  analise: 'Análise'
};

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export default function App() {
  const [state, setState] = useState<PersistedState>(() => loadInitialState());
  const [activeTab, setActiveTab] = useState<'conversa' | 'analise' | 'imagens'>('conversa');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [newSpaceModalOpen, setNewSpaceModalOpen] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState('');
  const [spaceSearch, setSpaceSearch] = useState('');
  const [expandedRefs, setExpandedRefs] = useState<Record<string, boolean>>({});
  const [previewImage, setPreviewImage] = useState<GalleryImage | null>(null);

  const [inputText, setInputText] = useState('');
  const [chatSearchQuery, setChatSearchQuery] = useState('');
  const [pendingCount, setPendingCount] = useState(0);
  const [imagePrompt, setImagePrompt] = useState('');
  const [generatingImage, setGeneratingImage] = useState(false);

  // Gallery filter & sort state
  const [galleryEngineFilter, setGalleryEngineFilter] = useState<string>('all');
  const [galleryDateFilter, setGalleryDateFilter] = useState<'all' | 'today' | '7d' | '30d'>('all');
  const [gallerySort, setGallerySort] = useState<'newest' | 'oldest' | 'engine'>('newest');

  // Analytics export confirmation notice
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  // Microphone (speech-to-text + real audio MediaRecorder fallback, auto-send, live meter + silence detection)
  const [isListening, setIsListening] = useState(false);
  const [isRecordingAudio, setIsRecordingAudio] = useState(false);
  const [isTranscribingAudio, setIsTranscribingAudio] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [audioLevels, setAudioLevels] = useState<number[]>(() => Array(12).fill(0.12));
  const [speechDetected, setSpeechDetected] = useState(false);
  const [micNotice, setMicNotice] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstanceLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<BlobPart[]>([]);
  const recordingTimerRef = useRef<number | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioRafRef = useRef<number | null>(null);
  const speechSilenceTimerRef = useRef<number | null>(null);
  const hasSpokenRef = useRef<boolean>(false);
  const lastLoudTimeRef = useRef<number>(0);
  const noiseFloorRef = useRef<number>(0.015);
  const latestTranscriptRef = useRef<string>('');
  const autoSentFromMicRef = useRef<boolean>(false);

  // Network, Cloud Auth & Viewport keyboard stability
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [health, setHealth] = useState<HealthCheckResult>({
    ok: true,
    latencyMs: 0,
    engine: 'Meta Llama Open-Source + Motor Local PT-PT',
    errorCode: null
  });
  const [refreshingStats, setRefreshingStats] = useState(false);
  const [cloudUser, setCloudUser] = useState<FirebaseUser | null>(null);
  const [cloudStatus, setCloudStatus] = useState<string>('Cache local ativa');
  const [authBusy, setAuthBusy] = useState(false);

  // Mobile virtual keyboard safe height & offsetTop (prevents layout cutting)
  const baselineHeightRef = useRef<number>(
    typeof window !== 'undefined' ? window.innerHeight : 800
  );
  const [viewportHeight, setViewportHeight] = useState<number | null>(() =>
    typeof window !== 'undefined' && window.visualViewport ? window.visualViewport.height : null
  );
  const [vvOffsetTop, setVvOffsetTop] = useState<number>(0);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState<boolean>(false);

  const chatEndRef = useRef<HTMLDivElement>(null);
  const chatInputRef = useRef<HTMLInputElement>(null);
  const queueLockRef = useRef<Promise<void>>(Promise.resolve());
  const stateRef = useRef<PersistedState>(state);
  stateRef.current = state;

  // Save state locally whenever it changes
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota overflow for large images; trim oldest inline cache if needed
      try {
        const trimmed: PersistedState = {
          ...state,
          images: state.images.slice(0, 12)
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
      } catch {
        // ignore
      }
    }
  }, [state]);

  // Mobile keyboard resize listener (anchors root to visualViewport so header and input never cut)
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;

    const handleResize = () => {
      if (vv.height > baselineHeightRef.current - 40) {
        baselineHeightRef.current = Math.max(baselineHeightRef.current, vv.height);
      }
      const keyboardVisible =
        vv.height < baselineHeightRef.current - 120 ||
        vv.height < window.innerHeight - 120;

      setViewportHeight(vv.height);
      setVvOffsetTop(Math.max(0, vv.offsetTop));
      setIsKeyboardOpen(keyboardVisible);

      if (window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
      if (keyboardVisible && activeTab === 'conversa') {
        window.requestAnimationFrame(() => {
          chatEndRef.current?.scrollIntoView({ behavior: 'auto' });
        });
      }
    };

    handleResize();
    vv.addEventListener('resize', handleResize);
    vv.addEventListener('scroll', handleResize);
    return () => {
      vv.removeEventListener('resize', handleResize);
      vv.removeEventListener('scroll', handleResize);
    };
  }, [activeTab]);

  // Network health check + online/offline recovery
  const runHealthDiagnostics = useCallback(async () => {
    setRefreshingStats(true);
    const res = await pingServerHealth();
    setHealth(res);
    if (cloudUser) {
      const fsCheck = await testFirestoreConnection();
      setCloudStatus(fsCheck.detail);
    }
    setRefreshingStats(false);
  }, [cloudUser]);

  useEffect(() => {
    runHealthDiagnostics();
  }, [runHealthDiagnostics]);

  // Firebase Auth listener + initial cloud merge
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setCloudUser(user);
      if (!user) {
        setCloudStatus('Modo local (inicia sessão Google para sincronizar entre dispositivos)');
        return;
      }

      const fsCheck = await testFirestoreConnection();
      setCloudStatus(fsCheck.detail);

      try {
        await ensureUserAndSpaceInCloud(
          user.uid,
          user.displayName || user.email || 'Utilizador',
          stateRef.current.preferredStyle,
          stateRef.current.activeSpaceId,
          stateRef.current.spaces.find((s) => s.id === stateRef.current.activeSpaceId)?.name || 'Space Memory',
          'mais'
        );

        const cloudData = await fetchUserCloudData(user.uid);
        if (!cloudData) return;

        setState((prev) => {
          const existingSpaceIds = new Set(prev.spaces.map((s) => s.id));
          const mergedSpaces = [...prev.spaces];
          for (const s of cloudData.spaces) {
            const id = String(s.id || '');
            if (id && !existingSpaceIds.has(id)) {
              mergedSpaces.push({
                id,
                name: String(s.name || id),
                section: s.section === 'separador' ? 'separador' : 'mais'
              });
            }
          }

          const existingMsgIds = new Set(prev.messages.map((m) => m.id));
          const mergedMessages = [...prev.messages];
          for (const m of cloudData.messages) {
            const id = String(m.id || '');
            if (id && !existingMsgIds.has(id)) {
              mergedMessages.push({
                id,
                spaceId: String(m.spaceId || 'space_memory'),
                conversationId: String(m.conversationId || INITIAL_CONVERSATION_ID),
                sender: m.sender === 'user' ? 'user' : 'assistant',
                text: String(m.text || ''),
                taskType: (m.taskType as TaskType) || 'conversa',
                responder: String(m.responder || 'Space Memory Nuvem'),
                routeMode: m.routeMode === 'verificacao' ? 'verificacao' : 'rapido',
                learnedInsight: m.learnedInsight ? String(m.learnedInsight) : undefined,
                publicRef: m.publicRef ? String(m.publicRef) : undefined,
                imageId: m.imageId ? String(m.imageId) : undefined,
                latencyMs: Number(m.latencyMs || 0),
                feedback: (m.feedback as 'none' | 'good' | 'bad') || 'none',
                deliveryStatus: 'synced',
                createdAt: Date.now()
              });
            }
          }

          const existingImgIds = new Set(prev.images.map((img) => img.id));
          const mergedImages = [...prev.images];
          for (const img of cloudData.images) {
            const id = String(img.id || '');
            if (id && !existingImgIds.has(id)) {
              const prompt = String(img.prompt || 'Imagem');
              const seed = Number(img.seed || 1001);
              mergedImages.push({
                id,
                spaceId: String(img.spaceId || 'space_memory'),
                prompt,
                engine: String(img.engine || 'Nuvem Space Memory'),
                seed,
                dataUrl: buildLocalSpaceSvgDataUrl(prompt, seed),
                createdAt: Date.now()
              });
            }
          }

          return {
            ...prev,
            spaces: mergedSpaces,
            messages: mergedMessages,
            images: mergedImages
          };
        });
      } catch (err) {
        console.error('Erro na sincronização inicial:', err);
      }
    });

    return () => unsubscribe();
  }, []);

  const activeSpace = useMemo(
    () => state.spaces.find((s) => s.id === state.activeSpaceId) || state.spaces[0],
    [state.spaces, state.activeSpaceId]
  );

  const spaceConversations = useMemo(
    () =>
      state.conversations
        .filter((c) => c.spaceId === state.activeSpaceId)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [state.conversations, state.activeSpaceId]
  );

  const activeMessages = useMemo(
    () =>
      state.messages.filter(
        (m) => m.spaceId === state.activeSpaceId && m.conversationId === state.activeConversationId
      ),
    [state.messages, state.activeSpaceId, state.activeConversationId]
  );

  const normalizedChatQuery = chatSearchQuery.trim().toLowerCase();

  const displayedMessages = useMemo(() => {
    if (!normalizedChatQuery) return activeMessages;
    return activeMessages.filter((m) => {
      const textMatch = m.text.toLowerCase().includes(normalizedChatQuery);
      const responderMatch = m.responder.toLowerCase().includes(normalizedChatQuery);
      const taskMatch = TASK_LABEL[m.taskType].toLowerCase().includes(normalizedChatQuery);
      return textMatch || responderMatch || taskMatch;
    });
  }, [activeMessages, normalizedChatQuery]);

  // Apply high contrast flag to <html> element for global theme styling
  useEffect(() => {
    document.documentElement.dataset.highContrast = state.highContrast ? 'true' : 'false';
  }, [state.highContrast]);

  // Clear in-conversation search filter when switching conversation or space
  useEffect(() => {
    setChatSearchQuery('');
  }, [state.activeSpaceId, state.activeConversationId]);

  useEffect(() => {
    if (activeTab === 'conversa' && !normalizedChatQuery) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [activeMessages.length, pendingCount, activeTab, normalizedChatQuery]);

  const toggleHighContrast = useCallback(() => {
    setState((prev) => ({
      ...prev,
      highContrast: !prev.highContrast
    }));
  }, []);

  const renderHighlightedText = useCallback((text: string, query: string) => {
    const cleanQuery = query.trim();
    if (!cleanQuery) return text;
    const escaped = cleanQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(${escaped})`, 'gi');
    const parts = text.split(regex);
    return parts.map((part, idx) =>
      part.toLowerCase() === cleanQuery.toLowerCase() ? (
        <mark
          key={idx}
          className="bg-[#B7F34D] text-[#080A0F] px-0.5 rounded-xs font-semibold"
        >
          {part}
        </mark>
      ) : (
        <React.Fragment key={idx}>{part}</React.Fragment>
      )
    );
  }, []);

  // Sequential queue processor: ensures 3 messages in a row ALL get distinct answers cleanly
  const processMessageTask = useCallback(
    async (task: OutboxItem) => {
      const snapshot = stateRef.current;
      const historyForConv = snapshot.messages
        .filter((m) => m.spaceId === task.spaceId && m.conversationId === task.conversationId)
        .slice(-8)
        .map((m) => ({ sender: m.sender, text: m.text }));

      const recentReplies = snapshot.messages
        .filter((m) => m.sender === 'assistant')
        .slice(-5)
        .map((m) => m.text);

      const learningRules = snapshot.learningRecords
        .slice(-6)
        .map((r) => r.learnedRule);

      const apiRes = await sendChatResilient({
        message: task.text,
        history: historyForConv,
        spaceName: task.spaceName,
        preferredStyle: snapshot.preferredStyle,
        learningRules,
        recentReplies
      });

      const assistantMsgId = sanitizeId(`msg_ai_${Date.now()}_${Math.floor(Math.random() * 9999)}`);
      const newImage = apiRes.image;
      const now = Date.now();

      const assistantMsg: ChatMessage = {
        id: assistantMsgId,
        spaceId: task.spaceId,
        conversationId: task.conversationId,
        sender: 'assistant',
        text: apiRes.reply,
        taskType: apiRes.taskType,
        responder: apiRes.responder,
        routeMode: apiRes.routeMode,
        learnedInsight: apiRes.learnedInsight,
        publicRef: apiRes.publicRef,
        imageId: newImage?.id,
        imageDataUrl: newImage?.dataUrl,
        latencyMs: apiRes.latencyMs,
        feedback: 'none',
        deliveryStatus: apiRes.offlineFallback ? 'local' : 'synced',
        createdAt: now
      };

      setState((prev) => {
        const updatedMessages = prev.messages
          .map((m) =>
            m.id === task.userMessageId
              ? { ...m, deliveryStatus: (apiRes.offlineFallback ? 'queued' : 'synced') as 'synced' | 'queued' | 'local' }
              : m
          )
          .concat(assistantMsg);

        const updatedImages = newImage
          ? [
              {
                id: newImage.id,
                spaceId: task.spaceId,
                prompt: newImage.prompt,
                engine: newImage.engine,
                seed: newImage.seed,
                dataUrl: newImage.dataUrl,
                createdAt: now
              },
              ...prev.images
            ]
          : prev.images;

        const updatedOutbox = apiRes.offlineFallback
          ? prev.outbox
          : prev.outbox.filter((o) => o.userMessageId !== task.userMessageId);

        const updatedConversations = prev.conversations.map((c) =>
          c.id === task.conversationId
            ? {
                ...c,
                title: c.title === 'Nova conversa' || c.title === 'Conversa inicial'
                  ? task.text.slice(0, 32)
                  : c.title,
                updatedAt: now
              }
            : c
        );

        return {
          ...prev,
          messages: updatedMessages,
          images: updatedImages,
          outbox: updatedOutbox,
          conversations: updatedConversations
        };
      });

      if (!apiRes.offlineFallback) {
        setHealth((prev) => ({
          ...prev,
          ok: true,
          latencyMs: apiRes.latencyMs,
          errorCode: null
        }));
      }

      // Persist to Firebase Firestore if signed in
      const currentUser = auth.currentUser;
      if (currentUser) {
        const targetSpace = snapshot.spaces.find((s) => s.id === task.spaceId);
        const section = targetSpace?.section || 'mais';
        const displayName = currentUser.displayName || currentUser.email || 'Utilizador';

        try {
          if (newImage) {
            await saveImageMetaToCloud(
              currentUser.uid,
              newImage.id,
              task.spaceId,
              task.spaceName,
              section,
              newImage.prompt,
              newImage.engine,
              newImage.seed
            );
          }

          await saveMessageToCloud(
            currentUser.uid,
            {
              id: task.userMessageId,
              spaceId: task.spaceId,
              spaceName: task.spaceName,
              section,
              conversationId: task.conversationId,
              sender: 'user',
              text: task.text,
              taskType: apiRes.taskType,
              responder: 'Utilizador',
              routeMode: apiRes.routeMode,
              latencyMs: 0,
              feedback: 'none'
            },
            displayName,
            snapshot.preferredStyle
          );

          await saveMessageToCloud(
            currentUser.uid,
            {
              id: assistantMsg.id,
              spaceId: task.spaceId,
              spaceName: task.spaceName,
              section,
              conversationId: task.conversationId,
              sender: 'assistant',
              text: assistantMsg.text,
              taskType: assistantMsg.taskType,
              responder: assistantMsg.responder,
              routeMode: assistantMsg.routeMode,
              learnedInsight: assistantMsg.learnedInsight,
              publicRef: assistantMsg.publicRef,
              imageId: assistantMsg.imageId,
              latencyMs: assistantMsg.latencyMs,
              feedback: 'none'
            },
            displayName,
            snapshot.preferredStyle
          );
        } catch (err) {
          console.error('Erro ao gravar na nuvem:', err);
        }
      }
    },
    []
  );

  // Listen to browser online/offline events & auto-flush outbox queue silently
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      runHealthDiagnostics();
      const pendingOutbox = stateRef.current.outbox;
      if (pendingOutbox.length > 0) {
        for (const item of pendingOutbox) {
          queueLockRef.current = queueLockRef.current.then(async () => {
            setPendingCount((c) => c + 1);
            try {
              await processMessageTask(item);
            } finally {
              setPendingCount((c) => Math.max(0, c - 1));
            }
          });
        }
      }
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [processMessageTask, runHealthDiagnostics]);

  const enqueueAndSendMessage = useCallback(
    (rawText: string) => {
      const text = rawText.trim();
      if (!text) return;

      const current = stateRef.current;
      const spaceId = current.activeSpaceId;
      const spaceName = current.spaces.find((s) => s.id === spaceId)?.name || 'Space Memory';
      const conversationId = current.activeConversationId;
      const userMsgId = sanitizeId(`msg_u_${Date.now()}_${Math.floor(Math.random() * 9999)}`);

      const userMessage: ChatMessage = {
        id: userMsgId,
        spaceId,
        conversationId,
        sender: 'user',
        text,
        taskType: 'conversa',
        responder: 'Utilizador',
        routeMode: 'rapido',
        latencyMs: 0,
        feedback: 'none',
        deliveryStatus: 'queued',
        createdAt: Date.now()
      };

      const task: OutboxItem = {
        userMessageId: userMsgId,
        spaceId,
        spaceName,
        conversationId,
        text
      };

      setState((prev) => ({
        ...prev,
        messages: [...prev.messages, userMessage],
        outbox: [...prev.outbox, task]
      }));
      setInputText('');

      queueLockRef.current = queueLockRef.current.then(async () => {
        setPendingCount((c) => c + 1);
        try {
          await processMessageTask(task);
        } finally {
          setPendingCount((c) => Math.max(0, c - 1));
        }
      });
    },
    [processMessageTask]
  );

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    enqueueAndSendMessage(inputText);
  };

  const cleanupAudioResources = useCallback(() => {
    if (recordingTimerRef.current !== null) {
      window.clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (speechSilenceTimerRef.current !== null) {
      window.clearTimeout(speechSilenceTimerRef.current);
      speechSilenceTimerRef.current = null;
    }
    if (audioRafRef.current !== null) {
      window.cancelAnimationFrame(audioRafRef.current);
      audioRafRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach((track) => track.stop());
      audioStreamRef.current = null;
    }
    hasSpokenRef.current = false;
    noiseFloorRef.current = 0.015;
    setIsRecordingAudio(false);
    setRecordingSeconds(0);
    setSpeechDetected(false);
    setAudioLevels(Array(12).fill(0.12));
  }, []);

  useEffect(() => {
    return () => {
      cleanupAudioResources();
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, [cleanupAudioResources]);

  const startAudioRecorderFallback = useCallback(async () => {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      setMicNotice('Este navegador não permite aceder ao microfone.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      audioStreamRef.current = stream;

      if (typeof MediaRecorder === 'undefined') {
        stream.getTracks().forEach((t) => t.stop());
        setMicNotice('Gravação de áudio não suportada neste dispositivo.');
        return;
      }

      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      const chosenMime = preferredTypes.find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);

      audioChunksRef.current = [];
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const mimeType = recorder.mimeType || chosenMime || 'audio/webm';
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        cleanupAudioResources();

        if (blob.size < 300) {
          setMicNotice('Áudio demasiado curto. Toca no microfone e fala normalmente.');
          return;
        }

        setIsTranscribingAudio(true);
        try {
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => {
              const res = typeof reader.result === 'string' ? reader.result : '';
              const b64 = res.includes(',') ? res.split(',')[1] : res;
              resolve(b64);
            };
            reader.onerror = () => reject(new Error('READ_ERROR'));
            reader.readAsDataURL(blob);
          });

          const transcribed = await transcribeAudioResilient(base64, mimeType);
          if (transcribed.ok && transcribed.transcript) {
            setInputText('');
            enqueueAndSendMessage(transcribed.transcript);
          } else {
            setMicNotice(transcribed.error || 'Não foi possível transcrever o áudio.');
          }
        } catch {
          setMicNotice('Falha ao processar o áudio gravado.');
        } finally {
          setIsTranscribingAudio(false);
        }
      };

      recorder.start(250);
      setIsRecordingAudio(true);
      setRecordingSeconds(0);
      setSpeechDetected(false);
      hasSpokenRef.current = false;
      const startedAt = Date.now();
      lastLoudTimeRef.current = startedAt;
      noiseFloorRef.current = 0.015;

      recordingTimerRef.current = window.setInterval(() => {
        setRecordingSeconds((s) => {
          const next = s + 1;
          if (next >= 45 && recorder.state === 'recording') {
            try {
              recorder.stop();
            } catch {
              // ignore
            }
          }
          return next;
        });
      }, 1000);

      // Real-time Web Audio API RMS level meter + adaptive mobile silence detection for auto-send
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        try {
          const ctx = new AudioCtx();
          audioContextRef.current = ctx;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          analyser.smoothingTimeConstant = 0.65;
          source.connect(analyser);

          const timeData = new Uint8Array(analyser.fftSize);
          const freqData = new Uint8Array(analyser.frequencyBinCount);
          let lastUiUpdate = 0;

          const tickMeter = () => {
            if (!audioStreamRef.current || recorder.state !== 'recording') return;

            analyser.getByteTimeDomainData(timeData);
            let sumSq = 0;
            for (let i = 0; i < timeData.length; i++) {
              const norm = (timeData[i] - 128) / 128;
              sumSq += norm * norm;
            }
            const rms = Math.sqrt(sumSq / timeData.length);
            const now = Date.now();

            // Calibrate ambient noise floor during the first 450ms
            if (now - startedAt < 450) {
              noiseFloorRef.current = Math.min(0.06, Math.max(0.008, noiseFloorRef.current * 0.7 + rms * 0.3));
            }

            const speechThreshold = Math.max(0.022, noiseFloorRef.current * 2.05);
            const silenceThreshold = speechThreshold * 0.72;

            if (rms >= speechThreshold) {
              lastLoudTimeRef.current = now;
              if (!hasSpokenRef.current && now - startedAt > 220) {
                hasSpokenRef.current = true;
                setSpeechDetected(true);
              }
            } else if (hasSpokenRef.current && rms < silenceThreshold && now - lastLoudTimeRef.current > 1350) {
              // Auto-stop after 1.35s of silence following detected speech
              try {
                recorder.stop();
              } catch {
                // ignore
              }
              return;
            }

            if (now - lastUiUpdate >= 45) {
              lastUiUpdate = now;
              analyser.getByteFrequencyData(freqData);
              const bars: number[] = [];
              const binStep = Math.max(1, Math.floor(freqData.length / 16));
              for (let b = 0; b < 12; b++) {
                const rawVal = freqData[b * binStep] / 255;
                const boosted = Math.min(1, Math.max(0.1, rawVal * 1.45 + rms * 2.2));
                bars.push(Number(boosted.toFixed(2)));
              }
              setAudioLevels(bars);
            }

            audioRafRef.current = window.requestAnimationFrame(tickMeter);
          };

          audioRafRef.current = window.requestAnimationFrame(tickMeter);
        } catch {
          // ignore visualizer failure; recording continues
        }
      }
    } catch (err) {
      cleanupAudioResources();
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setMicNotice('Permissão de microfone bloqueada. Ativa o microfone nas definições do navegador.');
      } else {
        setMicNotice('Não foi possível abrir o microfone neste dispositivo.');
      }
    }
  }, [cleanupAudioResources, enqueueAndSendMessage]);

  // Dual-mode microphone: SpeechRecognition (auto-send + mobile silence timeout) with MediaRecorder real audio fallback
  const toggleMicrophone = () => {
    setMicNotice(null);

    if (isRecordingAudio && mediaRecorderRef.current) {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        cleanupAudioResources();
      }
      return;
    }

    if (isListening && recognitionRef.current) {
      if (speechSilenceTimerRef.current !== null) {
        window.clearTimeout(speechSilenceTimerRef.current);
        speechSilenceTimerRef.current = null;
      }
      recognitionRef.current.stop();
      return;
    }

    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionInstanceLike }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionInstanceLike }).webkitSpeechRecognition;

    if (!SpeechRec) {
      void startAudioRecorderFallback();
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = 'pt-PT';
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;
      latestTranscriptRef.current = '';
      autoSentFromMicRef.current = false;
      setSpeechDetected(false);

      rec.onresult = (event) => {
        let combined = '';
        let hasFinal = false;
        for (let i = 0; i < event.results.length; i++) {
          const res = event.results[i];
          combined += res[0]?.transcript || '';
          if (res.isFinal) hasFinal = true;
        }
        const cleaned = combined.trim();
        latestTranscriptRef.current = cleaned;
        setInputText(cleaned);

        if (cleaned) {
          setSpeechDetected(true);
          setAudioLevels(
            Array.from({ length: 12 }, (_, idx) =>
              Number(Math.min(1, 0.25 + ((idx * 17 + cleaned.length * 13) % 70) / 100).toFixed(2))
            )
          );

          // Mobile silence guard: if interim result pauses 1.35s without isFinal, stop and auto-send
          if (speechSilenceTimerRef.current !== null) {
            window.clearTimeout(speechSilenceTimerRef.current);
          }
          speechSilenceTimerRef.current = window.setTimeout(() => {
            if (!autoSentFromMicRef.current && latestTranscriptRef.current.trim()) {
              try {
                rec.stop();
              } catch {
                // ignore
              }
            }
          }, 1350);
        }

        if (hasFinal && cleaned && !autoSentFromMicRef.current) {
          if (speechSilenceTimerRef.current !== null) {
            window.clearTimeout(speechSilenceTimerRef.current);
            speechSilenceTimerRef.current = null;
          }
          autoSentFromMicRef.current = true;
          rec.stop();
          enqueueAndSendMessage(cleaned);
        }
      };

      rec.onerror = (ev) => {
        if (speechSilenceTimerRef.current !== null) {
          window.clearTimeout(speechSilenceTimerRef.current);
          speechSilenceTimerRef.current = null;
        }
        setIsListening(false);
        setSpeechDetected(false);
        setAudioLevels(Array(12).fill(0.12));
        if (ev.error === 'service-not-allowed' || ev.error === 'audio-capture' || ev.error === 'network') {
          void startAudioRecorderFallback();
        } else if (ev.error === 'not-allowed') {
          setMicNotice('Permissão de microfone recusada. Verifica o acesso ao microfone no navegador.');
        } else if (ev.error !== 'aborted' && ev.error !== 'no-speech') {
          void startAudioRecorderFallback();
        }
      };

      rec.onend = () => {
        if (speechSilenceTimerRef.current !== null) {
          window.clearTimeout(speechSilenceTimerRef.current);
          speechSilenceTimerRef.current = null;
        }
        setIsListening(false);
        setSpeechDetected(false);
        setAudioLevels(Array(12).fill(0.12));
        const text = latestTranscriptRef.current.trim();
        if (text && !autoSentFromMicRef.current) {
          autoSentFromMicRef.current = true;
          enqueueAndSendMessage(text);
        }
      };

      recognitionRef.current = rec;
      rec.start();
      setIsListening(true);
    } catch {
      setIsListening(false);
      void startAudioRecorderFallback();
    }
  };

  // Start a brand-new conversation in the active space
  const handleNewConversation = () => {
    const convId = sanitizeId(`conv_${Date.now()}_${Math.floor(Math.random() * 999)}`);
    const newConv: ConversationMeta = {
      id: convId,
      spaceId: state.activeSpaceId,
      title: 'Nova conversa',
      updatedAt: Date.now()
    };
    setState((prev) => ({
      ...prev,
      conversations: [newConv, ...prev.conversations],
      activeConversationId: convId
    }));
    setHistoryOpen(false);
    setActiveTab('conversa');
    chatInputRef.current?.focus();
  };

  // Switch Space (ensures a conversation exists for that space)
  const handleSelectSpace = (spaceId: string) => {
    const existingConv = state.conversations.find((c) => c.spaceId === spaceId);
    if (existingConv) {
      setState((prev) => ({
        ...prev,
        activeSpaceId: spaceId,
        activeConversationId: existingConv.id
      }));
    } else {
      const convId = sanitizeId(`conv_${spaceId}_${Date.now()}`);
      setState((prev) => ({
        ...prev,
        activeSpaceId: spaceId,
        conversations: [
          { id: convId, spaceId, title: 'Conversa inicial', updatedAt: Date.now() },
          ...prev.conversations
        ],
        activeConversationId: convId
      }));
    }
    setDrawerOpen(false);
    setActiveTab('conversa');
  };

  const handleCreateSpace = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newSpaceName.trim();
    if (!trimmed) return;
    const spaceId = sanitizeId(`sp_${Date.now()}`);
    const convId = sanitizeId(`conv_${Date.now()}`);

    setState((prev) => ({
      ...prev,
      spaces: [...prev.spaces, { id: spaceId, name: trimmed, section: 'mais' }],
      activeSpaceId: spaceId,
      conversations: [
        { id: convId, spaceId, title: 'Conversa inicial', updatedAt: Date.now() },
        ...prev.conversations
      ],
      activeConversationId: convId
    }));
    setNewSpaceName('');
    setNewSpaceModalOpen(false);
    setDrawerOpen(false);
  };

  // Good / Bad feedback per task (actively teaches the assistant!)
  const handleFeedback = async (msg: ChatMessage, rating: 'good' | 'bad') => {
    const topic = TASK_LABEL[msg.taskType];
    const learnedRule =
      rating === 'good'
        ? `Manter clareza em ${topic} (${msg.routeMode})`
        : msg.routeMode === 'rapido'
          ? `Aprofundar mais em ${topic} quando pedido`
          : `Simplificar passos em ${topic}`;

    const nextStyle: PreferredStyle =
      rating === 'bad' && state.preferredStyle === 'equilibrado'
        ? 'detalhado'
        : rating === 'good' && msg.text.length < 180
          ? 'curto'
          : state.preferredStyle;

    const record: LearningRecord = {
      id: sanitizeId(`fb_${msg.id}`),
      messageId: msg.id,
      taskType: msg.taskType,
      rating,
      topic,
      learnedRule,
      createdAt: Date.now()
    };

    setState((prev) => ({
      ...prev,
      preferredStyle: nextStyle,
      messages: prev.messages.map((m) => (m.id === msg.id ? { ...m, feedback: rating } : m)),
      learningRecords: [
        record,
        ...prev.learningRecords.filter((r) => r.messageId !== msg.id)
      ].slice(0, 40)
    }));

    if (auth.currentUser) {
      try {
        await updateMessageFeedbackInCloud(
          auth.currentUser.uid,
          msg.id,
          rating,
          msg.taskType,
          topic,
          learnedRule
        );
      } catch (err) {
        console.error('Erro ao sincronizar feedback:', err);
      }
    }
  };

  // Generate Image directly from the Imagens tab
  const handleGenerateGalleryImage = async (e: React.FormEvent) => {
    e.preventDefault();
    const promptText = imagePrompt.trim();
    if (!promptText || generatingImage) return;

    setGeneratingImage(true);
    try {
      const result = await generateImageResilient(promptText);
      const item: GalleryImage = {
        id: result.id,
        spaceId: state.activeSpaceId,
        prompt: result.prompt,
        engine: result.engine,
        seed: result.seed,
        dataUrl: result.dataUrl,
        createdAt: Date.now()
      };

      setState((prev) => ({
        ...prev,
        images: [item, ...prev.images]
      }));
      setImagePrompt('');

      if (auth.currentUser) {
        await saveImageMetaToCloud(
          auth.currentUser.uid,
          item.id,
          state.activeSpaceId,
          activeSpace.name,
          activeSpace.section,
          item.prompt,
          item.engine,
          item.seed
        );
      }
    } finally {
      setGeneratingImage(false);
    }
  };

  const handleDeleteImage = async (imgId: string) => {
    setState((prev) => ({
      ...prev,
      images: prev.images.filter((i) => i.id !== imgId)
    }));
    if (previewImage?.id === imgId) {
      setPreviewImage(null);
    }
    if (auth.currentUser) {
      try {
        await deleteImageMetaInCloud(auth.currentUser.uid, imgId);
      } catch {
        // ignore
      }
    }
  };

  // Real Analytics computed strictly from actual state (zero fake static numbers!)
  const realAnalytics = useMemo(() => {
    const userMsgs = state.messages.filter((m) => m.sender === 'user');
    const aiMsgs = state.messages.filter((m) => m.sender === 'assistant');

    const totalWords = state.messages.reduce(
      (acc, m) => acc + (m.text ? m.text.trim().split(/\s+/).length : 0),
      0
    );

    const measuredLatencies = aiMsgs.map((m) => m.latencyMs).filter((ms) => ms > 0);
    const avgLatency =
      measuredLatencies.length > 0
        ? Math.round(measuredLatencies.reduce((a, b) => a + b, 0) / measuredLatencies.length)
        : health.latencyMs;

    const goodCount = state.learningRecords.filter((r) => r.rating === 'good').length;
    const badCount = state.learningRecords.filter((r) => r.rating === 'bad').length;
    const totalRatings = goodCount + badCount;
    const approvalRate = totalRatings > 0 ? Math.round((goodCount / totalRatings) * 100) : null;

    const byTask: Record<TaskType, { total: number; good: number; bad: number }> = {
      conversa: { total: 0, good: 0, bad: 0 },
      codigo: { total: 0, good: 0, bad: 0 },
      imagem: { total: 0, good: 0, bad: 0 },
      analise: { total: 0, good: 0, bad: 0 }
    };

    for (const m of aiMsgs) {
      byTask[m.taskType].total += 1;
      if (m.feedback === 'good') byTask[m.taskType].good += 1;
      if (m.feedback === 'bad') byTask[m.taskType].bad += 1;
    }

    const serializedSizeKb = Math.max(
      1,
      Math.round(new Blob([JSON.stringify(state)]).size / 1024)
    );

    return {
      userCount: userMsgs.length,
      aiCount: aiMsgs.length,
      totalMessages: state.messages.length,
      totalWords,
      avgLatency,
      goodCount,
      badCount,
      totalRatings,
      approvalRate,
      byTask,
      imageCount: state.images.length,
      outboxPending: state.outbox.length,
      serializedSizeKb
    };
  }, [state, health.latencyMs]);

  const availableGalleryEngines = useMemo(() => {
    const engines = new Set<string>();
    for (const img of state.images) {
      if (img.engine) engines.add(img.engine);
    }
    return Array.from(engines).sort((a, b) => a.localeCompare(b, 'pt-PT'));
  }, [state.images]);

  const filteredImages = useMemo(() => {
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    const list = state.images.filter((img) => {
      if (galleryEngineFilter !== 'all' && img.engine !== galleryEngineFilter) {
        return false;
      }
      if (galleryDateFilter === 'today' && img.createdAt < startOfToday.getTime()) {
        return false;
      }
      if (galleryDateFilter === '7d' && img.createdAt < now - 7 * 86400000) {
        return false;
      }
      if (galleryDateFilter === '30d' && img.createdAt < now - 30 * 86400000) {
        return false;
      }
      return true;
    });

    return list.sort((a, b) => {
      if (gallerySort === 'oldest') return a.createdAt - b.createdAt;
      if (gallerySort === 'engine') {
        const cmp = a.engine.localeCompare(b.engine, 'pt-PT');
        return cmp !== 0 ? cmp : b.createdAt - a.createdAt;
      }
      return b.createdAt - a.createdAt;
    });
  }, [state.images, galleryEngineFilter, galleryDateFilter, gallerySort]);

  const handleExportAnalyticsReport = () => {
    const now = new Date();
    const dateStamp = now.toISOString().slice(0, 10);
    const formattedDate = now.toLocaleString('pt-PT');
    const approvalText =
      realAnalytics.approvalRate !== null ? `${realAnalytics.approvalRate}%` : 'Sem votos';

    const lines = [
      '============================================================',
      'SPACE MEMORY — RELATÓRIO RESUMIDO DE ANÁLISE IA',
      '============================================================',
      `Data de exportação: ${formattedDate}`,
      `Espaço ativo: ${activeSpace.name}`,
      `Ligação e motor: ${health.engine} (${health.ok ? 'HTTP 200 OK' : 'Modo local'})`,
      `Estado da nuvem: ${cloudStatus}`,
      '',
      '--- MÉTRICAS REAIS ---',
      `Total de mensagens: ${realAnalytics.totalMessages} (${realAnalytics.userCount} enviadas / ${realAnalytics.aiCount} respostas)`,
      `Latência média: ${realAnalytics.avgLatency} ms`,
      `Taxa de aprovação (Bom/Mau): ${approvalText} (${realAnalytics.goodCount} Bom / ${realAnalytics.badCount} Mau)`,
      `Imagens guardadas: ${realAnalytics.imageCount}`,
      `Total de palavras: ${realAnalytics.totalWords}`,
      `Memória ocupada: ${realAnalytics.serializedSizeKb} KB`,
      `Mensagens em fila pendente: ${realAnalytics.outboxPending}`,
      `Estilo aprendido atual: ${state.preferredStyle}`,
      '',
      '--- DESEMPENHO POR TAREFA ---',
      ...(['conversa', 'codigo', 'imagem', 'analise'] as TaskType[]).map((t) => {
        const stats = realAnalytics.byTask[t];
        return `• ${TASK_LABEL[t]}: ${stats.total} respostas (${stats.good} Bom / ${stats.bad} Mau)`;
      }),
      '',
      '--- REGISTOS DE APRENDIZAGEM ---',
      ...(state.learningRecords.length === 0
        ? ['Sem registos de aprendizagem guardados até ao momento.']
        : state.learningRecords.map(
            (rec, idx) =>
              `${idx + 1}. [${new Date(rec.createdAt).toLocaleString('pt-PT')}] ${rec.topic} (${rec.rating === 'good' ? 'Bom' : 'Mau'}) — ${rec.learnedRule}`
          )),
      '============================================================'
    ];

    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `space-memory-relatorio-${dateStamp}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    setExportNotice(`Relatório exportado (space-memory-relatorio-${dateStamp}.txt).`);
    window.setTimeout(() => setExportNotice(null), 4000);
  };

  const filteredSeparadores = useMemo(
    () =>
      state.spaces.filter(
        (s) =>
          s.section === 'separador' &&
          s.name.toLowerCase().includes(spaceSearch.trim().toLowerCase())
      ),
    [state.spaces, spaceSearch]
  );

  const filteredMais = useMemo(
    () =>
      state.spaces.filter(
        (s) =>
          s.section === 'mais' &&
          s.name.toLowerCase().includes(spaceSearch.trim().toLowerCase())
      ),
    [state.spaces, spaceSearch]
  );

  const handleCloudAuth = async () => {
    setAuthBusy(true);
    try {
      if (cloudUser) {
        await signOutUser();
      } else {
        await signInWithGoogle();
      }
      setMoreMenuOpen(false);
    } catch (err) {
      console.error('Auth error:', err);
    } finally {
      setAuthBusy(false);
    }
  };

  return (
    <div
      style={{
        top: `${vvOffsetTop}px`,
        height: viewportHeight ? `${viewportHeight}px` : '100dvh'
      }}
      className="fixed inset-x-0 flex flex-col w-full bg-[#080A0F] text-[#F3F5F7] overflow-hidden"
    >
      {/* Compact Sticky Top Header (<= 54px, single row, NO decorative dots on mascot) */}
      <header className="shrink-0 h-[54px] px-3 md:px-6 bg-[#080A0F]/95 border-b border-white/[0.07] flex items-center justify-between gap-3 z-30">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Abrir espaços Muse"
            className="min-w-[44px] min-h-[44px] rounded-full bg-[#151821] hover:bg-[#1D2230] border border-white/[0.07] flex items-center justify-center transition"
          >
            <Menu className="w-5 h-5 text-slate-200" />
          </button>

          {activeTab === 'conversa' && (
            <button
              type="button"
              onClick={() => setHistoryOpen(true)}
              aria-label="Histórico de conversas"
              className="min-w-[44px] min-h-[44px] rounded-full bg-[#151821] hover:bg-[#1D2230] border border-white/[0.07] flex items-center justify-center transition"
            >
              <History className="w-4 h-4 text-slate-300" />
            </button>
          )}
        </div>

        {/* Center Brand: Unified Mascot + Active Space Name (zero dots) */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-full overflow-hidden border border-[#B7F34D]/60 bg-[#11141B] shrink-0">
            <img
              src={MASCOT_IMG}
              alt="Mascote Space Memory"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
          <span className="text-[15px] font-semibold tracking-tight text-[#F3F5F7] truncate">
            {activeSpace.name}
          </span>
        </div>

        {/* Right Actions: High Contrast, New Conversation (+) & Menu (···) */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 relative">
          <button
            type="button"
            onClick={toggleHighContrast}
            aria-pressed={state.highContrast}
            aria-label={
              state.highContrast ? 'Desativar tema de alto contraste' : 'Ativar tema de alto contraste'
            }
            title={state.highContrast ? 'Alto contraste ativo' : 'Alternar alto contraste'}
            className={`min-w-[40px] min-h-[40px] sm:min-w-[44px] sm:min-h-[44px] rounded-full border flex items-center justify-center transition ${
              state.highContrast
                ? 'bg-[#B7F34D] text-[#080A0F] border-[#B7F34D]'
                : 'bg-[#151821] hover:bg-[#1D2230] border-white/[0.07] text-slate-200'
            }`}
          >
            <Contrast className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>

          <button
            type="button"
            onClick={handleNewConversation}
            aria-label="Nova conversa"
            title="Nova conversa"
            className="min-w-[40px] min-h-[40px] sm:min-w-[44px] sm:min-h-[44px] rounded-full bg-[#151821] hover:bg-[#1D2230] border border-white/[0.07] flex items-center justify-center transition"
          >
            <Plus className="w-4 h-4 sm:w-5 sm:h-5 text-slate-200" />
          </button>

          <button
            type="button"
            onClick={() => setMoreMenuOpen((v) => !v)}
            aria-label="Opções de ligação e nuvem"
            className="min-w-[40px] min-h-[40px] sm:min-w-[44px] sm:min-h-[44px] rounded-full bg-[#151821] hover:bg-[#1D2230] border border-white/[0.07] flex items-center justify-center transition"
          >
            <MoreHorizontal className="w-4 h-4 sm:w-5 sm:h-5 text-slate-200" />
          </button>

          {moreMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setMoreMenuOpen(false)}
              />
              <div className="absolute right-0 top-[52px] w-72 bg-[#141821] border border-white/10 rounded-2xl shadow-2xl p-3 z-50 space-y-2">
                <div className="px-2 py-1.5 border-b border-white/[0.06] text-xs text-slate-300 space-y-1">
                  <div className="font-semibold text-[#F3F5F7] flex items-center justify-between">
                    <span>Estado da Ligação</span>
                    <span className="font-mono-tabular text-[#B7F34D]">
                      {isOnline && health.ok ? `${health.latencyMs}ms` : 'Modo Local'}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {health.engine}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={toggleHighContrast}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl hover:bg-white/[0.05] text-left text-xs text-slate-200 flex items-center justify-between transition"
                >
                  <span className="flex items-center gap-2">
                    <Contrast className="w-4 h-4 text-[#B7F34D]" />
                    <span>Tema de alto contraste</span>
                  </span>
                  <span className="font-mono-tabular text-[11px] text-[#B7F34D]">
                    {state.highContrast ? 'Ativo' : 'Normal'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleCloudAuth}
                  disabled={authBusy}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl bg-[#1C2230] hover:bg-[#242B3D] text-left text-xs font-medium flex items-center justify-between transition"
                >
                  <span className="flex items-center gap-2 text-slate-100">
                    {cloudUser ? (
                      <Cloud className="w-4 h-4 text-[#B7F34D]" />
                    ) : (
                      <CloudOff className="w-4 h-4 text-slate-400" />
                    )}
                    <span>
                      {cloudUser
                        ? `Nuvem ligada (${cloudUser.displayName || 'Google'})`
                        : 'Ligar Nuvem Google (Multi-dispositivo)'}
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    runHealthDiagnostics();
                    setMoreMenuOpen(false);
                  }}
                  className="w-full min-h-[44px] px-3 py-2 rounded-xl hover:bg-white/[0.05] text-left text-xs text-slate-200 flex items-center gap-2 transition"
                >
                  <RefreshCw className="w-4 h-4 text-[#B7F34D]" />
                  <span>Testar ligação e sincronizar fila</span>
                </button>
              </div>
            </>
          )}
        </div>
      </header>

      {/* Main Content Area (Expands on desktop, keeps full scroll space on mobile) */}
      <div className="flex-1 min-h-0 flex w-full max-w-6xl mx-auto relative">
        {/* Desktop Sidebar Preview (Muse) */}
        <aside className="hidden lg:flex lg:w-72 shrink-0 flex-col border-r border-white/[0.07] bg-[#0B0D13] p-4 space-y-5 overflow-y-auto">
          <div className="flex items-center justify-between">
            <span className="text-lg font-bold tracking-tight">Muse</span>
            <button
              type="button"
              onClick={() => setNewSpaceModalOpen(true)}
              className="text-xs font-medium text-[#B7F34D] hover:underline flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Criar</span>
            </button>
          </div>

          <div className="space-y-1">
            <div className="text-[11px] font-semibold tracking-wider text-slate-500 px-2 pb-1">
              Separadores
            </div>
            {state.spaces
              .filter((s) => s.section === 'separador')
              .map((space) => (
                <button
                  key={space.id}
                  type="button"
                  onClick={() => handleSelectSpace(space.id)}
                  className={`w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-medium flex items-center gap-3 transition text-left ${
                    state.activeSpaceId === space.id
                      ? 'bg-[#1A202C] text-[#F3F5F7]'
                      : 'text-slate-300 hover:bg-white/[0.04]'
                  }`}
                >
                  <MessageSquare className="w-4 h-4 text-slate-400 shrink-0" />
                  <span className="truncate">{space.name}</span>
                </button>
              ))}
          </div>

          <div className="space-y-1">
            <div className="text-[11px] font-semibold tracking-wider text-slate-500 px-2 pb-1">
              Mais
            </div>
            {state.spaces
              .filter((s) => s.section === 'mais')
              .map((space) => (
                <button
                  key={space.id}
                  type="button"
                  onClick={() => handleSelectSpace(space.id)}
                  className={`w-full min-h-[42px] px-3 py-2 rounded-xl text-sm font-medium flex items-center gap-3 transition text-left ${
                    state.activeSpaceId === space.id
                      ? 'bg-[#1A202C] text-[#F3F5F7]'
                      : 'text-slate-300 hover:bg-white/[0.04]'
                  }`}
                >
                  {space.id === 'space_memory' ? (
                    <img
                      src={MASCOT_IMG}
                      alt="Space Memory"
                      referrerPolicy="no-referrer"
                      className="w-5 h-5 rounded-full object-cover border border-[#B7F34D]/60 shrink-0"
                    />
                  ) : (
                    <Sparkles className="w-4 h-4 text-slate-400 shrink-0" />
                  )}
                  <span className="truncate">{space.name}</span>
                </button>
              ))}
          </div>
        </aside>

        {/* Active Tab Viewport */}
        <main className="flex-1 min-w-0 min-h-0 flex flex-col">
          {/* TAB 1: CONVERSA */}
          {activeTab === 'conversa' && (
            <div className="flex-1 min-h-0 flex flex-col">
              {/* In-Conversation Search Bar */}
              <div className="shrink-0 px-3 py-2 bg-[#080A0F] border-b border-white/[0.06]">
                <div className="flex items-center gap-2 bg-[#11141B] border border-white/[0.08] rounded-full px-3 min-h-[38px] focus-within:border-[#B7F34D]/60 transition">
                  <Search className="w-4 h-4 text-slate-400 shrink-0" />
                  <input
                    type="search"
                    value={chatSearchQuery}
                    onChange={(e) => setChatSearchQuery(e.target.value)}
                    aria-label="Pesquisar mensagens na conversa atual"
                    placeholder="Pesquisar mensagens na conversa atual..."
                    className="flex-1 min-w-0 bg-transparent text-base sm:text-xs text-[#F3F5F7] placeholder-slate-400 focus:outline-none py-1"
                  />
                  {normalizedChatQuery && (
                    <>
                      <span className="text-[11px] font-mono-tabular text-[#B7F34D] shrink-0">
                        {displayedMessages.length}/{activeMessages.length}
                      </span>
                      <button
                        type="button"
                        onClick={() => setChatSearchQuery('')}
                        aria-label="Limpar pesquisa da conversa"
                        className="p-1 text-slate-400 hover:text-white shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Scrollable Messages */}
              <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
                {activeMessages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center px-4 py-8">
                    <div className="w-20 h-20 rounded-full overflow-hidden border-2 border-[#B7F34D]/70 bg-[#11141B] mb-4 shadow-lg">
                      <img
                        src={MASCOT_IMG}
                        alt="Mascote Space Memory"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <h1 className="text-xl font-bold text-[#F3F5F7] mb-1.5">
                      {activeSpace.name}
                    </h1>
                    <p className="text-sm text-slate-400 max-w-sm leading-relaxed mb-5">
                      Escreve uma pergunta rápida, envia código para verificação ou pede uma imagem — o histórico fica guardado entre abas e dispositivos.
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2 max-w-md">
                      {[
                        'Olá, tudo bem?',
                        'Cria uma imagem de uma nave orbital',
                        'Explica como evitas o erro código 0 no telemóvel'
                      ].map((suggestion) => (
                        <button
                          key={suggestion}
                          type="button"
                          onClick={() => enqueueAndSendMessage(suggestion)}
                          className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#11141B] hover:bg-[#191E2A] border border-white/[0.08] text-xs text-slate-200 transition"
                        >
                          {suggestion}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : displayedMessages.length === 0 ? (
                  <div className="py-12 flex flex-col items-center justify-center text-center space-y-3">
                    <p className="text-sm text-slate-300">
                      Nenhuma mensagem encontrada para "{chatSearchQuery.trim()}".
                    </p>
                    <button
                      type="button"
                      onClick={() => setChatSearchQuery('')}
                      className="min-h-[40px] px-4 py-2 rounded-full bg-[#B7F34D] text-[#080A0F] text-xs font-semibold"
                    >
                      Limpar pesquisa
                    </button>
                  </div>
                ) : (
                  displayedMessages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${
                        msg.sender === 'user' ? 'items-end' : 'items-start'
                      }`}
                    >
                      <div
                        className={`flex items-start gap-2.5 ${
                          msg.sender === 'user' ? 'max-w-[82%]' : 'max-w-[92%] md:max-w-[80%]'
                        }`}
                      >
                        {msg.sender === 'assistant' && (
                          <div className="w-8 h-8 rounded-full overflow-hidden border border-[#B7F34D]/60 bg-[#11141B] shrink-0 mt-0.5">
                            <img
                              src={MASCOT_IMG}
                              alt="Space Memory"
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          </div>
                        )}

                        <div
                          className={
                            msg.sender === 'user'
                              ? 'bg-[#B7F34D] text-[#080A0F] font-medium px-4 py-2.5 rounded-2xl rounded-br-sm text-[15px] leading-snug'
                              : 'bg-[#12151E] border border-white/[0.08] text-[#F3F5F7] px-4 py-3 rounded-2xl rounded-bl-sm text-[15px] leading-relaxed space-y-3'
                          }
                        >
                          <div className="whitespace-pre-wrap break-words">
                            {normalizedChatQuery
                              ? renderHighlightedText(msg.text, chatSearchQuery)
                              : msg.text}
                          </div>

                          {msg.imageDataUrl && (
                            <div className="rounded-xl overflow-hidden border border-white/10 bg-[#080A0F]">
                              <img
                                src={msg.imageDataUrl}
                                alt={msg.text}
                                referrerPolicy="no-referrer"
                                className="w-full max-h-64 object-cover cursor-pointer"
                                onClick={() => {
                                  const found = state.images.find((i) => i.id === msg.imageId);
                                  if (found) setPreviewImage(found);
                                }}
                              />
                              <div className="px-3 py-2 flex items-center justify-between text-xs text-slate-400">
                                <span>Guardada na aba Imagens</span>
                                <button
                                  type="button"
                                  onClick={() => setActiveTab('imagens')}
                                  className="text-[#B7F34D] font-medium hover:underline"
                                >
                                  Ver galeria
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Metadata + Who Responds + Learned / Public Reference + Bom/Mau Feedback */}
                      {msg.sender === 'assistant' ? (
                        <div className="mt-1.5 ml-10 space-y-1.5 max-w-[90%] md:max-w-[78%]">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400">
                            <span className="text-slate-300 font-medium">{msg.responder}</span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {msg.routeMode === 'verificacao' ? 'Verificação' : 'Rápido'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{TASK_LABEL[msg.taskType]}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">{msg.latencyMs}ms</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatShortTime(msg.createdAt)}</span>
                          </div>

                          {(msg.learnedInsight || msg.publicRef) && (
                            <div>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedRefs((prev) => ({
                                    ...prev,
                                    [msg.id]: !prev[msg.id]
                                  }))
                                }
                                className="text-[11px] text-slate-400 hover:text-[#B7F34D] transition"
                              >
                                {expandedRefs[msg.id]
                                  ? 'Ocultar aprendizagem e referência'
                                  : 'Ver o que aprendeu e referência pública'}
                              </button>
                              {expandedRefs[msg.id] && (
                                <div className="mt-1.5 p-2.5 rounded-xl bg-[#0F1219] border border-white/[0.06] text-[11px] text-slate-300 space-y-1 leading-relaxed">
                                  {msg.learnedInsight && (
                                    <div>
                                      <span className="text-[#B7F34D] font-medium">Aprendizagem: </span>
                                      {msg.learnedInsight}
                                    </div>
                                  )}
                                  {msg.publicRef && (
                                    <div className="text-slate-400">{msg.publicRef}</div>
                                  )}
                                </div>
                              )}
                            </div>
                          )}

                          {/* Feedback Bom / Mau por tarefa */}
                          <div className="flex items-center gap-2 pt-0.5">
                            <button
                              type="button"
                              onClick={() => handleFeedback(msg, 'good')}
                              className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1.5 border transition ${
                                msg.feedback === 'good'
                                  ? 'bg-[#B7F34D]/15 border-[#B7F34D]/50 text-[#B7F34D]'
                                  : 'bg-[#11141B] border-white/[0.07] text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              <ThumbsUp className="w-3.5 h-3.5" />
                              <span>Bom ({TASK_LABEL[msg.taskType]})</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleFeedback(msg, 'bad')}
                              className={`min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1.5 border transition ${
                                msg.feedback === 'bad'
                                  ? 'bg-rose-500/15 border-rose-500/50 text-rose-300'
                                  : 'bg-[#11141B] border-white/[0.07] text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              <ThumbsDown className="w-3.5 h-3.5" />
                              <span>Mau</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="mt-1 mr-1 text-[10px] text-slate-500">
                          {formatShortTime(msg.createdAt)}
                          {msg.deliveryStatus === 'queued' && ' · Em fila para sincronizar'}
                        </div>
                      )}
                    </div>
                  ))
                )}

                {pendingCount > 0 && (
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-full overflow-hidden border border-[#B7F34D]/60 bg-[#11141B] shrink-0">
                      <img
                        src={MASCOT_IMG}
                        alt="A responder"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="px-3.5 py-2 rounded-2xl bg-[#12151E] border border-white/[0.08] text-xs text-slate-300">
                      A preparar resposta ({pendingCount} na fila)...
                    </div>
                  </div>
                )}

                <div ref={chatEndRef} />
              </div>

              {/* Composer Area (stays cleanly anchored above virtual keyboard with comfortable spacing) */}
              <div className="shrink-0 px-3 pt-2.5 pb-3 bg-[#080A0F] border-t border-white/[0.06]">
                {(isRecordingAudio || isListening) && (
                  <div className="mb-2 px-3 py-2 rounded-2xl bg-[#121620] border border-[#B7F34D]/35 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                          speechDetected ? 'bg-[#B7F34D] animate-pulse' : 'bg-amber-400 animate-pulse'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-[#F3F5F7] truncate">
                          {isRecordingAudio
                            ? speechDetected
                              ? 'Voz detetada — envia ao pausar'
                              : 'A ouvir — começa a falar...'
                            : speechDetected
                              ? 'A transcrever em direto...'
                              : 'Microfone ativo (pt-PT)...'}
                        </div>
                        {isRecordingAudio && (
                          <div className="text-[10px] font-mono-tabular text-slate-400">
                            {String(Math.floor(recordingSeconds / 60)).padStart(1, '0')}:
                            {String(recordingSeconds % 60).padStart(2, '0')} · auto-envio por silêncio
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Real-time visual audio level meter */}
                    <div
                      aria-label="Nível de áudio em tempo real"
                      className="flex items-center gap-1 h-7 shrink-0 px-1"
                    >
                      {audioLevels.map((lvl, idx) => (
                        <span
                          key={idx}
                          style={{ height: `${Math.max(4, Math.round(lvl * 24))}px` }}
                          className={`w-1 rounded-full transition-all duration-75 ${
                            lvl > 0.35 ? 'bg-[#B7F34D]' : 'bg-[#B7F34D]/55'
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {micNotice && (
                  <div className="mb-2 px-3 py-1.5 rounded-xl bg-[#151923] text-xs text-slate-200 flex items-center justify-between">
                    <span>{micNotice}</span>
                    <button
                      type="button"
                      onClick={() => setMicNotice(null)}
                      className="text-slate-400 hover:text-white ml-2 p-1"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {(!isOnline || state.outbox.length > 0) && (
                  <div className="mb-2 text-center text-[11px] text-slate-400">
                    {!isOnline
                      ? 'Sem rede — resposta local imediata e sincronização automática ao voltar.'
                      : `${state.outbox.length} mensagem em sincronização automática.`}
                  </div>
                )}

                <form
                  onSubmit={handleChatSubmit}
                  className="flex items-center gap-2 bg-[#12151E] border border-white/[0.1] rounded-full px-2.5 py-1.5 focus-within:border-[#B7F34D]/60 transition"
                >
                  <button
                    type="button"
                    onClick={toggleMicrophone}
                    disabled={isTranscribingAudio}
                    aria-label={
                      isRecordingAudio
                        ? 'Parar gravação e enviar áudio'
                        : isListening
                          ? 'Parar microfone'
                          : 'Falar e enviar automaticamente'
                    }
                    title="Falar e enviar automaticamente"
                    className={`min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition shrink-0 ${
                      isListening || isRecordingAudio
                        ? 'bg-[#B7F34D] text-[#080A0F]'
                        : 'text-slate-300 hover:bg-white/[0.06]'
                    } disabled:opacity-50`}
                  >
                    {isRecordingAudio ? (
                      <Square className="w-4 h-4 fill-current" />
                    ) : isListening ? (
                      <MicOff className="w-4 h-4" />
                    ) : (
                      <Mic className="w-4 h-4" />
                    )}
                  </button>

                  <input
                    ref={chatInputRef}
                    type="text"
                    value={inputText}
                    onFocus={() => {
                      window.setTimeout(() => {
                        chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
                      }, 150);
                    }}
                    onChange={(e) => setInputText(e.target.value)}
                    placeholder={
                      isRecordingAudio
                        ? `A gravar áudio (${recordingSeconds}s) — toca para enviar`
                        : isTranscribingAudio
                          ? 'A transcrever áudio para enviar...'
                          : isListening
                            ? 'A ouvir em português (envia sozinho)...'
                            : 'Escreve ou pede uma tarefa...'
                    }
                    className="flex-1 min-w-0 bg-transparent text-base text-[#F3F5F7] placeholder-slate-400 focus:outline-none py-1.5"
                  />

                  <button
                    type="submit"
                    disabled={!inputText.trim()}
                    aria-label="Enviar mensagem"
                    className="min-w-[44px] min-h-[44px] rounded-full bg-[#B7F34D] text-[#080A0F] flex items-center justify-center disabled:opacity-35 disabled:cursor-not-allowed hover:brightness-105 transition shrink-0"
                  >
                    <ArrowUp className="w-4 h-4 stroke-[2.5]" />
                  </button>
                </form>
              </div>
            </div>
          )}

          {/* TAB 2: ANÁLISE IA (100% REAL DATA) */}
          {activeTab === 'analise' && (
            <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-[#F3F5F7]">Análise IA com dados reais</h2>
                  <p className="text-xs text-slate-400">
                    Métricas calculadas em direto das tuas mensagens, latência e feedback
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleExportAnalyticsReport}
                    className="min-h-[44px] px-4 py-2 rounded-full bg-[#151923] hover:bg-[#1D2332] border border-white/[0.1] text-[#F3F5F7] text-xs font-semibold flex items-center gap-2 transition whitespace-nowrap"
                  >
                    <FileText className="w-4 h-4 text-[#B7F34D]" />
                    <span>Exportar relatório</span>
                  </button>

                  <button
                    type="button"
                    onClick={runHealthDiagnostics}
                    disabled={refreshingStats}
                    className="min-h-[44px] px-4 py-2 rounded-full bg-[#B7F34D] text-[#080A0F] text-xs font-semibold flex items-center gap-2 hover:brightness-105 disabled:opacity-60 transition whitespace-nowrap"
                  >
                    <RefreshCw className={`w-4 h-4 ${refreshingStats ? 'animate-spin' : ''}`} />
                    <span>{refreshingStats ? 'A atualizar...' : 'Atualizar agora'}</span>
                  </button>
                </div>
              </div>

              {exportNotice && (
                <div className="px-3.5 py-2.5 rounded-xl bg-[#B7F34D]/12 border border-[#B7F34D]/35 text-xs text-[#B7F34D] flex items-center justify-between">
                  <span>{exportNotice}</span>
                  <button
                    type="button"
                    onClick={() => setExportNotice(null)}
                    className="p-1 hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Real KPI Grid */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-[#11141B] border border-white/[0.07] rounded-2xl p-4">
                  <div className="text-xs text-slate-400">Mensagens reais</div>
                  <div className="text-2xl font-bold font-mono-tabular text-[#F3F5F7] mt-1">
                    {realAnalytics.totalMessages}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    {realAnalytics.userCount} enviadas · {realAnalytics.aiCount} respostas
                  </div>
                </div>

                <div className="bg-[#11141B] border border-white/[0.07] rounded-2xl p-4">
                  <div className="text-xs text-slate-400">Latência média</div>
                  <div className="text-2xl font-bold font-mono-tabular text-[#B7F34D] mt-1">
                    {realAnalytics.avgLatency}ms
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    {health.ok ? 'Rede estável (sem erro 0)' : 'Modo local ativo'}
                  </div>
                </div>

                <div className="bg-[#11141B] border border-white/[0.07] rounded-2xl p-4">
                  <div className="text-xs text-slate-400">Aprovação (Bom/Mau)</div>
                  <div className="text-2xl font-bold font-mono-tabular text-[#F3F5F7] mt-1">
                    {realAnalytics.approvalRate !== null ? `${realAnalytics.approvalRate}%` : '—'}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    {realAnalytics.goodCount} bom · {realAnalytics.badCount} mau
                  </div>
                </div>

                <div className="bg-[#11141B] border border-white/[0.07] rounded-2xl p-4">
                  <div className="text-xs text-slate-400">Imagens e memória</div>
                  <div className="text-2xl font-bold font-mono-tabular text-[#F3F5F7] mt-1">
                    {realAnalytics.imageCount}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">
                    {realAnalytics.totalWords} palavras · {realAnalytics.serializedSizeKb} KB
                  </div>
                </div>
              </div>

              {/* Breakdown by Task Type + Learning Log */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-[#11141B] border border-white/[0.07] rounded-2xl p-4 space-y-3">
                  <h3 className="text-sm font-semibold text-[#F3F5F7]">
                    Desempenho por tarefa
                  </h3>
                  <div className="divide-y divide-white/[0.06] text-xs">
                    {(['conversa', 'codigo', 'imagem', 'analise'] as TaskType[]).map((t) => {
                      const stats = realAnalytics.byTask[t];
                      return (
                        <div key={t} className="py-2.5 flex items-center justify-between">
                          <span className="font-medium text-slate-200">{TASK_LABEL[t]}</span>
                          <span className="font-mono-tabular text-slate-400">
                            {stats.total} respostas · {stats.good} bom · {stats.bad} mau
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  <div className="pt-2 border-t border-white/[0.06] text-xs text-slate-400 flex items-center justify-between">
                    <span>Estilo aprendido atual</span>
                    <span className="text-[#B7F34D] font-medium capitalize">
                      {state.preferredStyle}
                    </span>
                  </div>
                </div>

                <div className="bg-[#11141B] border border-white/[0.07] rounded-2xl p-4 space-y-3">
                  <h3 className="text-sm font-semibold text-[#F3F5F7]">
                    O que o assistente aprendeu
                  </h3>
                  {state.learningRecords.length === 0 ? (
                    <p className="text-xs text-slate-400 leading-relaxed">
                      Ainda não existem votos registados. Usa os botões Bom ou Mau nas respostas da conversa para o Space Memory registar regras reais de preferência.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-56 overflow-y-auto">
                      {state.learningRecords.slice(0, 8).map((rec) => (
                        <div
                          key={rec.id}
                          className="p-2.5 rounded-xl bg-[#161A24] border border-white/[0.05] text-xs space-y-0.5"
                        >
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-[#B7F34D] font-medium">
                              {rec.topic} · {rec.rating === 'good' ? 'Bom' : 'Mau'}
                            </span>
                            <span className="text-slate-500">{formatShortTime(rec.createdAt)}</span>
                          </div>
                          <div className="text-slate-200">{rec.learnedRule}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Network & Cloud Sync Diagnostics */}
              <div className="bg-[#11141B] border border-white/[0.07] rounded-2xl p-4 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[#F3F5F7]">Diagnóstico móvel e nuvem</span>
                  <span className="font-mono-tabular text-[#B7F34D]">
                    {health.ok ? 'HTTP 200 OK' : `Recuperado (código ${health.errorCode || '0'})`}
                  </span>
                </div>
                <div className="text-slate-400">
                  Motor ativo: {health.engine} · Fila pendente: {realAnalytics.outboxPending}
                </div>
                <div className="text-slate-400">
                  Estado nuvem: {cloudStatus}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: IMAGENS (INSTANT GENERATION + PERSISTENT GALLERY) */}
          {activeTab === 'imagens' && (
            <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-[#F3F5F7]">Estúdio de Imagens</h2>
                  <p className="text-xs text-slate-400">
                    Geração open-source e galeria partilhada com a conversa
                  </p>
                </div>
                <span className="text-xs font-mono-tabular text-slate-400">
                  {filteredImages.length === state.images.length
                    ? `${state.images.length} guardadas`
                    : `${filteredImages.length} de ${state.images.length}`}
                </span>
              </div>

              <form
                onSubmit={handleGenerateGalleryImage}
                className="bg-[#11141B] border border-white/[0.08] rounded-2xl p-3.5 space-y-3"
              >
                <textarea
                  value={imagePrompt}
                  onChange={(e) => setImagePrompt(e.target.value)}
                  rows={2}
                  placeholder="Descreve a imagem a gerar (ex: astronauta a programar na órbita lunar)..."
                  className="w-full bg-[#0A0C12] border border-white/[0.08] rounded-xl p-3 text-base text-[#F3F5F7] placeholder-slate-500 focus:outline-none focus:border-[#B7F34D]/60 resize-none"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400">
                    FLUX Open-Source · fallback local instantâneo
                  </span>
                  <button
                    type="submit"
                    disabled={!imagePrompt.trim() || generatingImage}
                    className="min-h-[42px] px-4 py-2 rounded-full bg-[#B7F34D] text-[#080A0F] text-xs font-semibold flex items-center gap-2 hover:brightness-105 disabled:opacity-45 transition whitespace-nowrap"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>{generatingImage ? 'A gerar...' : 'Gerar imagem'}</span>
                  </button>
                </div>
              </form>

              {/* Filter & Sort Controls (Date, Engine, Order) */}
              {state.images.length > 0 && (
                <div className="bg-[#11141B] border border-white/[0.07] rounded-2xl p-3 flex flex-wrap items-center gap-2.5">
                  <div className="flex items-center gap-1.5 text-xs text-slate-400 mr-1">
                    <SlidersHorizontal className="w-3.5 h-3.5 text-[#B7F34D]" />
                    <span className="font-medium">Filtrar e ordenar:</span>
                  </div>

                  <select
                    aria-label="Filtrar por data"
                    value={galleryDateFilter}
                    onChange={(e) => setGalleryDateFilter(e.target.value as 'all' | 'today' | '7d' | '30d')}
                    className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#0A0C12] border border-white/[0.08] text-xs text-[#F3F5F7] focus:outline-none focus:border-[#B7F34D]/60"
                  >
                    <option value="all">Todas as datas</option>
                    <option value="today">Hoje</option>
                    <option value="7d">Últimos 7 dias</option>
                    <option value="30d">Últimos 30 dias</option>
                  </select>

                  <select
                    aria-label="Filtrar por motor gerador"
                    value={galleryEngineFilter}
                    onChange={(e) => setGalleryEngineFilter(e.target.value)}
                    className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#0A0C12] border border-white/[0.08] text-xs text-[#F3F5F7] focus:outline-none focus:border-[#B7F34D]/60 max-w-[180px]"
                  >
                    <option value="all">Todos os motores</option>
                    {availableGalleryEngines.map((eng) => (
                      <option key={eng} value={eng}>
                        {eng}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Ordenar imagens"
                    value={gallerySort}
                    onChange={(e) => setGallerySort(e.target.value as 'newest' | 'oldest' | 'engine')}
                    className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#0A0C12] border border-white/[0.08] text-xs text-[#F3F5F7] focus:outline-none focus:border-[#B7F34D]/60"
                  >
                    <option value="newest">Mais recentes</option>
                    <option value="oldest">Mais antigas</option>
                    <option value="engine">Por motor (A–Z)</option>
                  </select>

                  {(galleryDateFilter !== 'all' || galleryEngineFilter !== 'all' || gallerySort !== 'newest') && (
                    <button
                      type="button"
                      onClick={() => {
                        setGalleryDateFilter('all');
                        setGalleryEngineFilter('all');
                        setGallerySort('newest');
                      }}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl text-xs text-[#B7F34D] hover:bg-white/[0.04] transition"
                    >
                      Limpar
                    </button>
                  )}
                </div>
              )}

              {state.images.length === 0 ? (
                <div className="py-12 flex flex-col items-center justify-center text-center space-y-3">
                  <div className="w-16 h-16 rounded-full overflow-hidden border border-[#B7F34D]/60 bg-[#11141B]">
                    <img
                      src={MASCOT_IMG}
                      alt="Mascote Space Memory"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <p className="text-sm text-slate-300 max-w-xs">
                    Ainda não geraste imagens. Escreve uma descrição acima ou pede na Conversa para a imagem aparecer aqui.
                  </p>
                </div>
              ) : filteredImages.length === 0 ? (
                <div className="py-10 flex flex-col items-center justify-center text-center space-y-3 bg-[#11141B] border border-white/[0.06] rounded-2xl p-6">
                  <p className="text-sm text-slate-300">
                    Nenhuma imagem corresponde aos filtros selecionados.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setGalleryDateFilter('all');
                      setGalleryEngineFilter('all');
                      setGallerySort('newest');
                    }}
                    className="min-h-[40px] px-4 py-2 rounded-full bg-[#B7F34D] text-[#080A0F] text-xs font-semibold"
                  >
                    Mostrar todas as imagens
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {filteredImages.map((img) => (
                    <div
                      key={img.id}
                      className="bg-[#11141B] border border-white/[0.08] rounded-2xl overflow-hidden flex flex-col"
                    >
                      <button
                        type="button"
                        onClick={() => setPreviewImage(img)}
                        className="aspect-video w-full bg-[#080A0F] overflow-hidden block"
                      >
                        <img
                          src={img.dataUrl}
                          alt={img.prompt}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover hover:scale-[1.02] transition-transform duration-200"
                        />
                      </button>

                      <div className="p-3 flex-1 flex flex-col justify-between gap-2">
                        <p className="text-xs text-slate-200 line-clamp-2 leading-relaxed">
                          {img.prompt}
                        </p>
                        <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between text-[11px] text-slate-400">
                          <span className="truncate mr-2">
                            {img.engine} · {formatShortTime(img.createdAt)}
                          </span>
                          <div className="flex items-center gap-2 shrink-0">
                            <a
                              href={img.dataUrl}
                              download={`space-memory-${img.seed}.png`}
                              className="text-[#B7F34D] hover:underline flex items-center gap-1"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Guardar</span>
                            </a>
                            <button
                              type="button"
                              onClick={() => handleDeleteImage(img.id)}
                              aria-label="Remover imagem"
                              className="text-slate-500 hover:text-rose-400 p-1"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Bottom 3-Tab Navigation Bar (hides cleanly when mobile keyboard is open in chat, generous spacing otherwise) */}
      {!(isKeyboardOpen && activeTab === 'conversa') && (
        <nav className="shrink-0 bg-[#0B0D13]/95 backdrop-blur-md border-t border-white/[0.08] pt-2 pb-[max(0.7rem,env(safe-area-inset-bottom))] px-4 z-30">
          <div className="max-w-lg mx-auto grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('conversa')}
              className={`min-h-[50px] py-1.5 rounded-2xl flex flex-col items-center justify-center gap-1.5 transition whitespace-nowrap ${
                activeTab === 'conversa'
                  ? 'text-[#B7F34D] bg-[#B7F34D]/[0.09]'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.03]'
              }`}
            >
              <MessageSquare className="w-[21px] h-[21px]" />
              <span className="text-[11px] font-medium leading-none">Conversa</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('analise')}
              className={`min-h-[50px] py-1.5 rounded-2xl flex flex-col items-center justify-center gap-1.5 transition whitespace-nowrap ${
                activeTab === 'analise'
                  ? 'text-[#B7F34D] bg-[#B7F34D]/[0.09]'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.03]'
              }`}
            >
              <LayoutGrid className="w-[21px] h-[21px]" />
              <span className="text-[11px] font-medium leading-none">Análise IA</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('imagens')}
              className={`min-h-[50px] py-1.5 rounded-2xl flex flex-col items-center justify-center gap-1.5 transition whitespace-nowrap ${
                activeTab === 'imagens'
                  ? 'text-[#B7F34D] bg-[#B7F34D]/[0.09]'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.03]'
              }`}
            >
              <Film className="w-[21px] h-[21px]" />
              <span className="text-[11px] font-medium leading-none">Imagens</span>
            </button>
          </div>
        </nav>
      )}

      {/* Slide-out Muse Drawer (Mobile & Tablet) */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-xs"
            onClick={() => setDrawerOpen(false)}
          />
          <div className="relative w-80 max-w-[85vw] h-full bg-[#0E1016] border-r border-white/[0.08] flex flex-col z-10">
            <div className="px-4 pt-5 pb-3 flex items-center justify-between">
              <h2 className="text-2xl font-bold tracking-tight">Muse</h2>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="min-w-[40px] min-h-[40px] rounded-full hover:bg-white/[0.06] flex items-center justify-center text-slate-300"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-3 pb-4 space-y-5">
              <div>
                <div className="px-2 pb-1.5 text-[11px] font-semibold tracking-wider text-slate-400">
                  SEPARADORES
                </div>
                <div className="space-y-1">
                  {filteredSeparadores.map((space) => (
                    <button
                      key={space.id}
                      type="button"
                      onClick={() => handleSelectSpace(space.id)}
                      className={`w-full min-h-[44px] px-3 py-2 rounded-xl text-[15px] font-medium flex items-center gap-3 transition text-left ${
                        state.activeSpaceId === space.id
                          ? 'bg-[#1D212B] text-[#F3F5F7]'
                          : 'text-slate-200 hover:bg-white/[0.04]'
                      }`}
                    >
                      <MessageSquare className="w-4 h-4 text-slate-300 shrink-0" />
                      <span className="truncate">{space.name}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="px-2 pb-1.5 text-[11px] font-semibold tracking-wider text-slate-400">
                  MAIS
                </div>
                <div className="space-y-1">
                  {filteredMais.map((space) => (
                    <button
                      key={space.id}
                      type="button"
                      onClick={() => handleSelectSpace(space.id)}
                      className={`w-full min-h-[44px] px-3 py-2 rounded-xl text-[15px] font-medium flex items-center gap-3 transition text-left ${
                        state.activeSpaceId === space.id
                          ? 'bg-[#1D212B] text-[#F3F5F7]'
                          : 'text-slate-200 hover:bg-white/[0.04]'
                      }`}
                    >
                      {space.id === 'space_memory' ? (
                        <img
                          src={MASCOT_IMG}
                          alt="Space Memory"
                          referrerPolicy="no-referrer"
                          className="w-6 h-6 rounded-full object-cover border border-[#B7F34D]/60 shrink-0"
                        />
                      ) : (
                        <Sparkles className="w-4 h-4 text-slate-300 shrink-0" />
                      )}
                      <span className="truncate">{space.name}</span>
                    </button>
                  ))}

                  <button
                    type="button"
                    onClick={() => setNewSpaceModalOpen(true)}
                    className="w-full min-h-[44px] px-3 py-2 rounded-xl text-[15px] font-medium flex items-center gap-3 text-slate-200 hover:bg-white/[0.04] transition"
                  >
                    <Plus className="w-4 h-4 text-slate-300" />
                    <span>Criar um espaço</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Muse Drawer Bottom Search & Cloud Sync */}
            <div className="p-3 border-t border-white/[0.06] flex items-center gap-2">
              <button
                type="button"
                onClick={handleCloudAuth}
                aria-label="Sincronizar conta Google"
                className="min-w-[42px] min-h-[42px] rounded-full bg-[#171B24] border border-white/[0.08] flex items-center justify-center shrink-0"
              >
                {cloudUser ? (
                  <Cloud className="w-4 h-4 text-[#B7F34D]" />
                ) : (
                  <CloudOff className="w-4 h-4 text-slate-400" />
                )}
              </button>

              <div className="flex-1 flex items-center gap-2 bg-[#171B24] border border-white/[0.08] rounded-full px-3 py-2">
                <Search className="w-4 h-4 text-slate-400 shrink-0" />
                <input
                  type="text"
                  value={spaceSearch}
                  onChange={(e) => setSpaceSearch(e.target.value)}
                  placeholder="Pesquisar"
                  className="w-full bg-transparent text-sm text-[#F3F5F7] placeholder-slate-400 focus:outline-none"
                />
              </div>

              <button
                type="button"
                onClick={handleNewConversation}
                aria-label="Nova conversa"
                className="min-w-[42px] min-h-[42px] rounded-full bg-[#171B24] border border-white/[0.08] flex items-center justify-center shrink-0"
              >
                <Plus className="w-4 h-4 text-slate-200" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Conversation History Modal */}
      {historyOpen && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-xs"
            onClick={() => setHistoryOpen(false)}
          />
          <div className="relative w-full max-w-md bg-[#11141B] border border-white/10 rounded-2xl p-4 z-10 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold">Conversas em {activeSpace.name}</h3>
              <button
                type="button"
                onClick={() => setHistoryOpen(false)}
                className="min-w-[36px] min-h-[36px] rounded-full hover:bg-white/[0.06] flex items-center justify-center text-slate-400"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-72 overflow-y-auto space-y-1.5">
              {spaceConversations.map((conv) => (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => {
                    setState((prev) => ({ ...prev, activeConversationId: conv.id }));
                    setHistoryOpen(false);
                  }}
                  className={`w-full min-h-[44px] px-3 py-2 rounded-xl text-left text-sm flex items-center justify-between transition ${
                    state.activeConversationId === conv.id
                      ? 'bg-[#B7F34D]/15 text-[#B7F34D] border border-[#B7F34D]/40'
                      : 'bg-[#171B24] text-slate-200 hover:bg-[#1E2430]'
                  }`}
                >
                  <span className="truncate pr-2">{conv.title}</span>
                  <span className="text-[11px] text-slate-400 flex items-center gap-1 shrink-0">
                    <Clock className="w-3 h-3" />
                    {formatShortTime(conv.updatedAt)}
                  </span>
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleNewConversation}
              className="w-full min-h-[44px] rounded-xl bg-[#B7F34D] text-[#080A0F] text-sm font-semibold flex items-center justify-center gap-2"
            >
              <Plus className="w-4 h-4" />
              <span>Nova conversa</span>
            </button>
          </div>
        </div>
      )}

      {/* Create Space Modal (replaces native window.prompt) */}
      {newSpaceModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-xs"
            onClick={() => setNewSpaceModalOpen(false)}
          />
          <form
            onSubmit={handleCreateSpace}
            className="relative w-full max-w-sm bg-[#11141B] border border-white/10 rounded-2xl p-5 z-10 space-y-4"
          >
            <h3 className="text-base font-semibold">Criar novo espaço</h3>
            <input
              type="text"
              value={newSpaceName}
              onChange={(e) => setNewSpaceName(e.target.value)}
              placeholder="Nome do espaço (ex: Projetos Mobile)"
              maxLength={60}
              autoFocus
              className="w-full bg-[#080A0F] border border-white/10 rounded-xl px-3.5 py-2.5 text-base text-[#F3F5F7] placeholder-slate-500 focus:outline-none focus:border-[#B7F34D]/60"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewSpaceModalOpen(false)}
                className="min-h-[40px] px-4 py-2 rounded-xl text-xs text-slate-300 hover:bg-white/[0.06]"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={!newSpaceName.trim()}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-[#B7F34D] text-[#080A0F] text-xs font-semibold disabled:opacity-40"
              >
                Criar espaço
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Fullscreen Image Lightbox Preview */}
      {previewImage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-sm">
          <div className="relative max-w-2xl w-full bg-[#11141B] border border-white/10 rounded-2xl overflow-hidden">
            <img
              src={previewImage.dataUrl}
              alt={previewImage.prompt}
              referrerPolicy="no-referrer"
              className="w-full max-h-[70dvh] object-contain bg-[#080A0F]"
            />
            <div className="p-4 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm text-[#F3F5F7] truncate">{previewImage.prompt}</p>
                <p className="text-xs text-slate-400">
                  {previewImage.engine} · {formatShortTime(previewImage.createdAt)}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={previewImage.dataUrl}
                  download={`space-memory-${previewImage.seed}.png`}
                  className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#B7F34D] text-[#080A0F] text-xs font-semibold flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4" />
                  <span>Guardar</span>
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewImage(null)}
                  className="min-h-[40px] min-w-[40px] rounded-xl bg-[#1A1F2B] text-slate-200 flex items-center justify-center"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

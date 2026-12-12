export type TaskType = 'conversa' | 'codigo' | 'imagem' | 'analise';
export type RouteMode = 'rapido' | 'verificacao';
export type PreferredStyle = 'curto' | 'equilibrado' | 'detalhado';

export interface ChatApiPayload {
  message: string;
  history: Array<{ sender: 'user' | 'assistant'; text: string }>;
  spaceName: string;
  preferredStyle: PreferredStyle;
  learningRules: string[];
  recentReplies: string[];
}

export interface GeneratedImagePayload {
  id: string;
  dataUrl: string;
  prompt: string;
  engine: string;
  seed: number;
  latencyMs?: number;
}

export interface ChatApiResponse {
  reply: string;
  responder: string;
  routeMode: RouteMode;
  taskType: TaskType;
  learnedInsight: string;
  publicRef: string;
  latencyMs: number;
  offlineFallback?: boolean;
  image?: GeneratedImagePayload;
}

export interface HealthCheckResult {
  ok: boolean;
  latencyMs: number;
  engine: string;
  errorCode: string | null;
}

const HEALTH_TIMEOUT_MS = 4500;
const CHAT_TIMEOUT_MS = 12000;
const IMAGE_TIMEOUT_MS = 14000;

async function resilientJsonFetch<T>(
  url: string,
  options: RequestInit,
  timeoutMs: number,
  retries = 1
): Promise<T> {
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        ...options,
        cache: 'no-store',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(options.headers || {})
        },
        signal: controller.signal
      });
      window.clearTimeout(timer);

      if (response.status === 0) {
        throw new Error('MOBILE_NETWORK_CODE_0');
      }

      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        throw new Error(`HTTP_${response.status}_NON_JSON`);
      }

      const data = (await response.json()) as T;
      if (!response.ok) {
        throw new Error(`HTTP_${response.status}`);
      }
      return data;
    } catch (err) {
      window.clearTimeout(timer);
      lastError = err;
      if (attempt < retries) {
        await new Promise((r) => window.setTimeout(r, 350 * (attempt + 1)));
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('MOBILE_NETWORK_CODE_0');
}

export async function pingServerHealth(): Promise<HealthCheckResult> {
  const startedAt = performance.now();
  try {
    const data = await resilientJsonFetch<{ ok: boolean; engine: string }>(
      '/api/health',
      { method: 'GET' },
      HEALTH_TIMEOUT_MS,
      1
    );
    return {
      ok: Boolean(data.ok),
      latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
      engine: data.engine || 'Meta Llama Open-Source',
      errorCode: null
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'CODE_0';
    return {
      ok: false,
      latencyMs: Math.max(1, Math.round(performance.now() - startedAt)),
      engine: 'Modo Offline Resiliente (Local PT-PT)',
      errorCode: msg.includes('CODE_0') || msg.includes('Failed to fetch') ? '0' : msg
    };
  }
}

export function buildLocalSpaceSvgDataUrl(prompt: string, seed: number): string {
  const palettes = [
    { bg1: '#070B14', bg2: '#132238', accent: '#B7F34D', glow: '#38BDF8', star: '#E2E8F0' },
    { bg1: '#090A12', bg2: '#1E1B3A', accent: '#B7F34D', glow: '#FB923C', star: '#F8FAFC' },
    { bg1: '#060D0B', bg2: '#102A26', accent: '#B7F34D', glow: '#34D399', star: '#ECFDF5' }
  ];
  const p = palettes[Math.abs(seed) % palettes.length];
  const planetX = 240 + (Math.abs(seed) % 320);
  const planetY = 170 + (Math.abs(seed) % 110);
  const planetR = 64 + (Math.abs(seed) % 32);

  let stars = '';
  for (let i = 0; i < 30; i++) {
    const x = ((Math.abs(seed) * (i + 7) * 37) % 760) + 20;
    const y = ((Math.abs(seed) * (i + 13) * 53) % 440) + 20;
    const r = ((i % 3) + 1) * 0.9;
    stars += `<circle cx="${x}" cy="${y}" r="${r}" fill="${p.star}" opacity="0.65" />`;
  }

  const safeTitle = prompt
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .slice(0, 48);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" width="800" height="500">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${p.bg1}"/>
        <stop offset="100%" stop-color="${p.bg2}"/>
      </linearGradient>
      <radialGradient id="planet" cx="35%" cy="30%" r="70%">
        <stop offset="0%" stop-color="${p.accent}"/>
        <stop offset="60%" stop-color="${p.glow}"/>
        <stop offset="100%" stop-color="${p.bg1}"/>
      </radialGradient>
    </defs>
    <rect width="800" height="500" fill="url(#sky)"/>
    ${stars}
    <ellipse cx="${planetX}" cy="${planetY}" rx="${planetR * 1.65}" ry="${planetR * 0.32}" fill="none" stroke="${p.accent}" stroke-opacity="0.45" stroke-width="3" transform="rotate(-14 ${planetX} ${planetY})"/>
    <circle cx="${planetX}" cy="${planetY}" r="${planetR}" fill="url(#planet)"/>
    <path d="M0 420 Q220 350 420 405 T800 375 L800 500 L0 500 Z" fill="${p.bg1}" opacity="0.85"/>
    <rect x="28" y="426" width="744" height="48" rx="14" fill="#0B0E16" fill-opacity="0.82" stroke="${p.accent}" stroke-opacity="0.35"/>
    <text x="48" y="456" fill="#F3F5F7" font-family="system-ui, sans-serif" font-size="18" font-weight="600">${safeTitle}</text>
  </svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function buildOfflineChatFallback(payload: ChatApiPayload, latencyMs: number): ChatApiResponse {
  const lower = payload.message.toLowerCase().trim();
  const recentSet = new Set(payload.recentReplies.map((r) => r.trim().toLowerCase()));
  const wantsImage = /(gera|gerar|cria|criar|faz|fazer|desenha|ilustra)\s+(uma?\s+)?(imagem|foto|ilustra|arte)/i.test(lower);

  if (wantsImage) {
    const seed = Math.floor(100000 + Math.random() * 899999);
    const cleanPrompt = payload.message.slice(0, 120);
    return {
      reply: `Gerei a imagem "${cleanPrompt}" localmente sem depender da rede e guardei-a na aba Imagens.`,
      responder: 'Estúdio Local Offline-First',
      routeMode: 'rapido',
      taskType: 'imagem',
      learnedInsight: 'Geração visual assegurada localmente quando o sinal móvel oscila.',
      publicRef: 'Referência pública (SVG Procedural & Cache Offline, síntese própria).',
      latencyMs,
      offlineFallback: true,
      image: {
        id: `img_${Date.now()}_${seed}`,
        dataUrl: buildLocalSpaceSvgDataUrl(cleanPrompt, seed),
        prompt: cleanPrompt,
        engine: 'Estúdio Procedural Local',
        seed
      }
    };
  }

  const greetings = [
    `Olá! Mesmo com oscilação na rede móvel, o espaço ${payload.spaceName} respondeu localmente e guardou a tua mensagem.`,
    `Boas! A ligação está em recuperação automática, mas continuo a responder normalmente por aqui.`,
    `Viva! O teu pedido ficou protegido na fila de sincronização e já tens resposta imediata.`
  ];
  const isGreeting = /^(ol[aá]|oi|boas|bom dia|boa tarde|tudo bem)/i.test(lower);

  let reply: string;
  if (isGreeting) {
    const unused = greetings.filter((g) => !recentSet.has(g.toLowerCase()));
    reply = (unused.length > 0 ? unused : greetings)[0];
  } else {
    reply = `Recebi "${payload.message}" no modo offline resiliente (${payload.spaceName}). A mensagem está na fila para sincronizar com o servidor assim que o sinal estabilizar.`;
  }

  return {
    reply,
    responder: 'Space Memory Local (Recuperação Código 0)',
    routeMode: 'rapido',
    taskType: 'conversa',
    learnedInsight: 'Fila automática ativada para evitar perda de mensagens em rede móvel.',
    publicRef: 'Referência pública (Offline Outbox Queue Pattern, síntese própria).',
    latencyMs,
    offlineFallback: true
  };
}

export async function sendChatResilient(payload: ChatApiPayload): Promise<ChatApiResponse> {
  const startedAt = performance.now();
  try {
    const data = await resilientJsonFetch<ChatApiResponse>(
      '/api/chat',
      {
        method: 'POST',
        body: JSON.stringify(payload)
      },
      CHAT_TIMEOUT_MS,
      1
    );
    return {
      ...data,
      latencyMs: data.latencyMs || Math.max(8, Math.round(performance.now() - startedAt))
    };
  } catch {
    const latencyMs = Math.max(5, Math.round(performance.now() - startedAt));
    return buildOfflineChatFallback(payload, latencyMs);
  }
}

export async function generateImageResilient(
  prompt: string,
  seed?: number
): Promise<GeneratedImagePayload> {
  const startedAt = performance.now();
  try {
    return await resilientJsonFetch<GeneratedImagePayload>(
      '/api/images',
      {
        method: 'POST',
        body: JSON.stringify({ prompt, seed })
      },
      IMAGE_TIMEOUT_MS,
      1
    );
  } catch {
    const fallbackSeed = seed || Math.floor(100000 + Math.random() * 899999);
    return {
      id: `img_${Date.now()}_${fallbackSeed}`,
      dataUrl: buildLocalSpaceSvgDataUrl(prompt, fallbackSeed),
      prompt,
      engine: 'Estúdio Procedural Local',
      seed: fallbackSeed,
      latencyMs: Math.max(5, Math.round(performance.now() - startedAt))
    };
  }
}

export interface AudioTranscribeResult {
  ok: boolean;
  transcript?: string;
  engine?: string;
  error?: string;
}

export async function transcribeAudioResilient(
  audioBase64: string,
  mimeType: string
): Promise<AudioTranscribeResult> {
  try {
    return await resilientJsonFetch<AudioTranscribeResult>(
      '/api/audio-transcribe',
      {
        method: 'POST',
        body: JSON.stringify({ audioBase64, mimeType })
      },
      15000,
      1
    );
  } catch {
    return {
      ok: false,
      error: 'Erro de rede ao enviar áudio para transcrição. Verifica a ligação e tenta novamente.'
    };
  }
}

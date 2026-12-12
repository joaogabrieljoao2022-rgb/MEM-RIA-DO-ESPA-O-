import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  User
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  limit,
  serverTimestamp
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

const ensuredProfiles = new Set<string>();
const ensuredSpaces = new Set<string>();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write'
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid ?? null,
      email: auth.currentUser?.email ?? null,
      emailVerified: auth.currentUser?.emailVerified ?? null,
      isAnonymous: auth.currentUser?.isAnonymous ?? null,
      tenantId: auth.currentUser?.tenantId ?? null,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email
        })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<{ connected: boolean; detail: string }> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { connected: true, detail: 'Ligação Firestore ativa' };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.toLowerCase().includes('offline') || msg.toLowerCase().includes('unavailable')) {
      return { connected: false, detail: 'Sem ligação à nuvem (modo cache local ativo)' };
    }
    return { connected: true, detail: 'Ligação Firestore verificada' };
  }
}

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutUser(): Promise<void> {
  ensuredProfiles.clear();
  ensuredSpaces.clear();
  await signOut(auth);
}

export { onAuthStateChanged };

const ID_REGEX = /^[a-zA-Z0-9_-]+$/;
export function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  return ID_REGEX.test(cleaned) && cleaned.length > 0 ? cleaned : `id_${Date.now()}`;
}

export function truncateText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

export async function ensureUserAndSpaceInCloud(
  uid: string,
  displayName: string,
  preferredStyle: 'curto' | 'equilibrado' | 'detalhado',
  spaceId: string,
  spaceName: string,
  section: 'separador' | 'mais'
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeSpaceId = sanitizeId(spaceId);
  const userPath = `users/${safeUid}`;
  const spaceKey = `${safeUid}:${safeSpaceId}`;

  if (!ensuredProfiles.has(safeUid)) {
    try {
      const userRef = doc(db, 'users', safeUid);
      const userSnap = await getDoc(userRef);
      if (!userSnap.exists()) {
        await setDoc(userRef, {
          uid: safeUid,
          displayName: truncateText(displayName || 'Utilizador', 80),
          preferredStyle,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
      } else {
        await updateDoc(userRef, {
          displayName: truncateText(displayName || 'Utilizador', 80),
          preferredStyle,
          updatedAt: serverTimestamp()
        });
      }
      ensuredProfiles.add(safeUid);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, userPath);
    }
  }

  if (!ensuredSpaces.has(spaceKey)) {
    const spacePath = `users/${safeUid}/spaces/${safeSpaceId}`;
    try {
      const spaceRef = doc(db, 'users', safeUid, 'spaces', safeSpaceId);
      const spaceSnap = await getDoc(spaceRef);
      if (!spaceSnap.exists()) {
        await setDoc(spaceRef, {
          id: safeSpaceId,
          ownerId: safeUid,
          name: truncateText(spaceName, 60),
          section,
          messageCount: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
      }
      ensuredSpaces.add(spaceKey);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, spacePath);
    }
  }
}

export interface CloudMessageInput {
  id: string;
  spaceId: string;
  spaceName: string;
  section: 'separador' | 'mais';
  conversationId: string;
  sender: 'user' | 'assistant';
  text: string;
  taskType: 'conversa' | 'codigo' | 'imagem' | 'analise';
  responder: string;
  routeMode: 'rapido' | 'verificacao';
  learnedInsight?: string;
  publicRef?: string;
  imageId?: string;
  latencyMs: number;
  feedback: 'none' | 'good' | 'bad';
}

export async function saveMessageToCloud(
  uid: string,
  msg: CloudMessageInput,
  displayName: string,
  preferredStyle: 'curto' | 'equilibrado' | 'detalhado'
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeSpaceId = sanitizeId(msg.spaceId);
  const safeMsgId = sanitizeId(msg.id);
  const path = `users/${safeUid}/messages/${safeMsgId}`;

  await ensureUserAndSpaceInCloud(
    safeUid,
    displayName,
    preferredStyle,
    safeSpaceId,
    msg.spaceName,
    msg.section
  );

  try {
    const payload: Record<string, unknown> = {
      id: safeMsgId,
      ownerId: safeUid,
      spaceId: safeSpaceId,
      conversationId: sanitizeId(msg.conversationId),
      sender: msg.sender,
      text: truncateText(msg.text || '...', 4000),
      taskType: msg.taskType,
      responder: truncateText(msg.responder || 'Space Memory', 100),
      routeMode: msg.routeMode,
      latencyMs: Math.min(120000, Math.max(0, Math.round(msg.latencyMs))),
      feedback: msg.feedback,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };

    if (msg.learnedInsight) {
      payload.learnedInsight = truncateText(msg.learnedInsight, 500);
    }
    if (msg.publicRef) {
      payload.publicRef = truncateText(msg.publicRef, 240);
    }
    if (msg.imageId) {
      payload.imageId = sanitizeId(msg.imageId);
    }

    await setDoc(doc(db, 'users', safeUid, 'messages', safeMsgId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateMessageFeedbackInCloud(
  uid: string,
  messageId: string,
  feedback: 'good' | 'bad',
  taskType: 'conversa' | 'codigo' | 'imagem' | 'analise',
  topic: string,
  learnedRule: string
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeMsgId = sanitizeId(messageId);
  const safeFeedbackId = sanitizeId(`fb_${safeMsgId}_${Date.now()}`);

  try {
    await updateDoc(doc(db, 'users', safeUid, 'messages', safeMsgId), {
      feedback,
      updatedAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${safeUid}/messages/${safeMsgId}`);
  }

  try {
    await setDoc(doc(db, 'users', safeUid, 'learning', safeFeedbackId), {
      id: safeFeedbackId,
      ownerId: safeUid,
      messageId: safeMsgId,
      taskType,
      rating: feedback,
      topic: truncateText(topic, 120),
      learnedRule: truncateText(learnedRule, 300),
      createdAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `users/${safeUid}/learning/${safeFeedbackId}`);
  }
}

export async function saveImageMetaToCloud(
  uid: string,
  imageId: string,
  spaceId: string,
  spaceName: string,
  section: 'separador' | 'mais',
  prompt: string,
  engine: string,
  seed: number
): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeImageId = sanitizeId(imageId);
  const safeSpaceId = sanitizeId(spaceId);
  const path = `users/${safeUid}/images/${safeImageId}`;

  await ensureUserAndSpaceInCloud(
    safeUid,
    auth.currentUser?.displayName || 'Utilizador',
    'equilibrado',
    safeSpaceId,
    spaceName,
    section
  );

  try {
    await setDoc(doc(db, 'users', safeUid, 'images', safeImageId), {
      id: safeImageId,
      ownerId: safeUid,
      spaceId: safeSpaceId,
      prompt: truncateText(prompt, 500),
      engine: truncateText(engine, 80),
      seed: Math.min(999999999, Math.max(0, Math.round(seed))),
      createdAt: serverTimestamp()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteImageMetaInCloud(uid: string, imageId: string): Promise<void> {
  const safeUid = sanitizeId(uid);
  const safeImageId = sanitizeId(imageId);
  try {
    await deleteDoc(doc(db, 'users', safeUid, 'images', safeImageId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${safeUid}/images/${safeImageId}`);
  }
}

function getCreatedAtMillis(data: Record<string, unknown>): number {
  const ts = data.createdAt as { toMillis?: () => number } | undefined;
  return ts && typeof ts.toMillis === 'function' ? ts.toMillis() : 0;
}

export async function fetchUserCloudData(uid: string) {
  const safeUid = sanitizeId(uid);
  try {
    const spacesQ = query(
      collection(db, 'users', safeUid, 'spaces'),
      where('ownerId', '==', safeUid),
      limit(30)
    );
    const messagesQ = query(
      collection(db, 'users', safeUid, 'messages'),
      where('ownerId', '==', safeUid),
      limit(120)
    );
    const imagesQ = query(
      collection(db, 'users', safeUid, 'images'),
      where('ownerId', '==', safeUid),
      limit(50)
    );
    const learningQ = query(
      collection(db, 'users', safeUid, 'learning'),
      where('ownerId', '==', safeUid),
      limit(50)
    );

    const [spacesSnap, messagesSnap, imagesSnap, learningSnap] = await Promise.all([
      getDocs(spacesQ),
      getDocs(messagesQ),
      getDocs(imagesQ),
      getDocs(learningQ)
    ]);

    const spaces = spacesSnap.docs.map((d) => d.data());
    const messages = messagesSnap.docs
      .map((d) => d.data())
      .sort((a, b) => getCreatedAtMillis(a) - getCreatedAtMillis(b));
    const images = imagesSnap.docs
      .map((d) => d.data())
      .sort((a, b) => getCreatedAtMillis(b) - getCreatedAtMillis(a));
    const learning = learningSnap.docs
      .map((d) => d.data())
      .sort((a, b) => getCreatedAtMillis(b) - getCreatedAtMillis(a));

    return { spaces, messages, images, learning };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, `users/${safeUid}`);
  }
}

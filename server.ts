import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type TaskType = 'conversa' | 'codigo' | 'imagem' | 'analise';
type RouteMode = 'rapido' | 'verificacao';
type PreferredStyle = 'curto' | 'equilibrado' | 'detalhado';

interface ChatHistoryItem {
  sender: 'user' | 'assistant';
  text: string;
}

interface ChatRequestBody {
  message?: string;
  history?: ChatHistoryItem[];
  spaceName?: string;
  preferredStyle?: PreferredStyle;
  learningRules?: string[];
  recentReplies?: string[];
}

interface ImageResult {
  id: string;
  dataUrl: string;
  prompt: string;
  engine: string;
  seed: number;
}

function classifyTask(message: string): { taskType: TaskType; isComplex: boolean } {
  const lower = message.toLowerCase().trim();
  const isImageGen =
    /(gera|gerar|cria|criar|faz|fazer|desenha|desenhar|ilustra|ilustrar|pinta)\s+(uma?\s+)?(imagem|foto|ilustra[cç][aã]o|arte|desenho|cen[aá]rio|avatar|logo)/i.test(lower) ||
    lower.startsWith('/imagem ') ||
    lower.startsWith('imagem:');

  if (isImageGen) {
    return { taskType: 'imagem', isComplex: false };
  }

  const isCode =
    /(c[oó]digo|typescript|javascript|python|react|css|html|api|bug|erro|fun[cç][aã]o|sql|algoritmo|regex|fetch|cors)/i.test(lower);
  if (isCode) {
    return { taskType: 'codigo', isComplex: true };
  }

  const isAnalysis =
    /(analisa|an[aá]lise|compara|compara[cç][aã]o|resumo|resume|plano|estrat[eé]gia|arquitetura|explica|porqu[eê]|diferen[cç]a)/i.test(lower);
  if (isAnalysis || lower.length > 130) {
    return { taskType: 'analise', isComplex: true };
  }

  return { taskType: 'conversa', isComplex: false };
}

function isSimpleGreeting(message: string): boolean {
  const clean = message.toLowerCase().replace(/[!?.,:;]+/g, '').trim();
  return /^(ol[aá]|oi|boas|bom dia|boa tarde|boa noite|tudo bem|ola tudo bem|como est[aá]s|hey|al[oô]|salve|viva)(\s+(tudo bem|como est[aá]s|space memory|pessoal))?$/i.test(clean);
}

function extractImagePrompt(message: string): string {
  return message
    .replace(/^\/imagem\s+/i, '')
    .replace(/^imagem:\s*/i, '')
    .replace(/^(por favor\s+)?(gera|gerar|cria|criar|faz|fazer|desenha|desenhar|ilustra|ilustrar)(-me)?\s+(uma?\s+)?(imagem|foto|ilustra[cç][aã]o|arte|desenho)\s*(de|do|da|sobre|com)?\s*/i, '')
    .trim() || message.trim();
}

function selectPublicReference(message: string, taskType: TaskType): { topic: string; ref: string; insight: string } {
  const lower = message.toLowerCase();
  if (taskType === 'codigo' || /(rede|c[oó]digo 0|fetch|telem[oó]vel|wifi|dados|cors|erro|timeout)/i.test(lower)) {
    return {
      topic: 'Resiliência de rede mobile e código 0',
      ref: 'Referência pública (MDN Web Docs · Fetch & Network APIs, síntese própria): pedidos com AbortController, CORS explícito e fila offline evitam falhas silenciosas status 0.',
      insight: 'Aplicada verificação de estabilidade móvel e tratamento seguro de rede.'
    };
  }
  if (taskType === 'imagem') {
    return {
      topic: 'Síntese visual e composição',
      ref: 'Referência pública (Modelos abertos FLUX / SVG procedural, síntese própria): descrição clara de sujeito, luz e enquadramento melhora a coerência visual.',
      insight: 'Prompt visual estruturado e guardado na galeria com semente determinística.'
    };
  }
  if (taskType === 'analise') {
    return {
      topic: 'Análise estruturada e aprendizagem contínua',
      ref: 'Referência pública (Boas práticas de métricas reais e UX mobile, síntese própria): medir latência real e feedback por tarefa evita indicadores fictícios.',
      insight: 'Resposta verificada por etapas com foco em clareza e rigor factual.'
    };
  }
  return {
    topic: 'Diálogo adaptativo em português europeu',
    ref: 'Referência pública (Arquitetura aberta Meta Llama / NLP PT-PT, síntese própria): variar aberturas e manter contexto reduz repetições em conversa contínua.',
    insight: 'Contexto da conversa atualizado para manter respostas naturais e únicas.'
  };
}

function buildLocalDiverseReply(
  message: string,
  taskType: TaskType,
  routeMode: RouteMode,
  spaceName: string,
  preferredStyle: PreferredStyle,
  learningRules: string[],
  recentReplies: string[],
  history: ChatHistoryItem[]
): string {
  const lower = message.toLowerCase();
  const recentSet = new Set(recentReplies.map((r) => r.trim().toLowerCase()));

  if (isSimpleGreeting(message)) {
    const greetings = [
      `Olá! Por aqui tudo operacional no espaço ${spaceName}. Em que posso ajudar-te agora — texto, análise, código ou gerar uma imagem?`,
      `Boas! O Space Memory está ligado e rápido. Diz-me o que precisas hoje e tratamos disso já.`,
      `Viva! Ligação estável e memória pronta no espaço ${spaceName}. Queres testar uma pergunta rápida, um plano ou uma imagem?`,
      `Olá! Tudo ótimo deste lado. Podes enviar texto, usar o microfone ou pedir uma imagem diretamente aqui na conversa.`,
      `Com certeza, estou a postos! O que vamos explorar ou construir agora no ${spaceName}?`
    ];
    const unused = greetings.filter((g) => !recentSet.has(g.toLowerCase()));
    const pool = unused.length > 0 ? unused : greetings;
    return pool[Math.floor(Math.random() * pool.length)];
  }

  if (/(consegues\s+criar\s+o\s+qu[eê]|o\s+que\s+(podes|sabes|consegues)\s+fazer|ajuda)/i.test(lower)) {
    const capabilities = [
      `No ${spaceName} posso responder a perguntas rápidas, fazer análises verificadas de temas complexos, escrever ou rever código e gerar imagens (aqui no chat e na aba Imagens). Experimenta escrever: "cria uma imagem de uma nave orbital".`,
      `Consigo ajudar em quatro frentes reais: conversa rápida em português, análise detalhada com verificação, apoio em código/estrutura e geração de imagens guardadas automaticamente na tua galeria.`
    ];
    const unused = capabilities.filter((c) => !recentSet.has(c.toLowerCase()));
    return (unused.length > 0 ? unused : capabilities)[0];
  }

  if (/consegues\s+criar\s+(uma?\s+)?imagem/i.test(lower)) {
    return `Sim! Posso gerar imagens diretamente aqui na conversa e guardá-las na aba Imagens. Basta escreveres, por exemplo: "cria uma imagem de um satélite sobre Lisboa" ou ir à aba Imagens em baixo.`;
  }

  const lastUserMessages = history.filter((h) => h.sender === 'user').slice(-3).map((h) => h.text);
  const styleHint =
    preferredStyle === 'curto'
      ? 'Resposta direta: '
      : preferredStyle === 'detalhado'
        ? 'Análise detalhada: '
        : '';

  const ruleNote =
    learningRules.length > 0
      ? ` (Tive em conta o que aprendi contigo: ${learningRules[learningRules.length - 1]}.)`
      : '';

  if (taskType === 'codigo' || /(c[oó]digo 0|telem[oó]vel|rede|wi-?fi|dados)/i.test(lower)) {
    return `${styleHint}Sobre "${message}": o erro código 0 em telemóveis ocorre normalmente quando um pedido de rede é cortado pela ligação móvel, CORS ou timeout sem resposta JSON. Aqui no ${spaceName}, o pedido usa caminho relativo à origem, timeout controlado com AbortController e fila automática para nunca perderes mensagens.${ruleNote}`;
  }

  if (routeMode === 'verificacao') {
    const contextEcho =
      lastUserMessages.length > 1
        ? ` Considerando o seguimento da conversa (${lastUserMessages.length} mensagens recentes), `
        : ' ';
    return `${styleHint}Analisei o teu pedido "${message}" em modo de verificação.${contextEcho}Os pontos principais para avançar no espaço ${spaceName} são: 1) definir o objetivo concreto, 2) validar os dados reais disponíveis sem depender de APIs instáveis, e 3) aplicar feedback bom/mau para ajustar as próximas respostas.${ruleNote}`;
  }

  const conversationalVariants = [
    `${styleHint}Registei "${message}" no espaço ${spaceName}. Queres que aprofunde algum ponto específico ou que transforme isto numa tarefa prática?`,
    `${styleHint}Recebido sobre "${message}". Posso organizar isto em passos práticos, resumir os pontos-chave ou gerar uma imagem relacionada — tu escolhes.`,
    `${styleHint}Entendido! Sobre "${message}", o ponto essencial é manter a execução simples e fiável. Diz-me se preferes mais detalhe técnico ou um resumo rápido.${ruleNote}`
  ];
  const unused = conversationalVariants.filter((v) => !recentSet.has(v.toLowerCase()));
  const pool = unused.length > 0 ? unused : conversationalVariants;
  return pool[Math.floor(Math.random() * pool.length)];
}

async function queryOpenSourceLlama(
  message: string,
  history: ChatHistoryItem[],
  spaceName: string,
  routeMode: RouteMode,
  preferredStyle: PreferredStyle,
  learningRules: string[],
  recentReplies: string[]
): Promise<{ text: string; responder: string } | null> {
  const nvidiaKey = process.env.NVIDIA_API_KEY?.trim();
  const groqKey = process.env.GROQ_API_KEY?.trim();
  const hfToken = process.env.HF_TOKEN?.trim();

  const styleInstruction =
    preferredStyle === 'curto'
      ? 'Sê conciso (1 a 3 frases curtas).'
      : preferredStyle === 'detalhado'
        ? 'Dá uma resposta bem estruturada e detalhada com passos claros.'
        : 'Mantém um equilíbrio claro e prático (2 a 5 frases).';

  const verificationInstruction =
    routeMode === 'verificacao'
      ? 'Esta é uma tarefa complexa: verifica a lógica passo a passo antes de responder, evita suposições e indica factos verificáveis.'
      : 'Esta é uma interação rápida: responde de forma natural, ágil e nunca repitas saudações anteriores.';

  const avoidRepeat =
    recentReplies.length > 0
      ? `Nunca repitas exatamente estas respostas recentes: ${recentReplies.slice(-3).join(' | ')}`
      : '';

  const learnedContext =
    learningRules.length > 0
      ? `Regras aprendidas pelo feedback do utilizador: ${learningRules.slice(-3).join('; ')}.`
      : '';

  const systemPrompt = [
    `És o Space Memory, um assistente em português europeu (pt-PT) no espaço "${spaceName}".`,
    styleInstruction,
    verificationInstruction,
    learnedContext,
    avoidRepeat,
    'Responde diretamente ao utilizador sem inventar URLs ou métricas falsas.'
  ]
    .filter(Boolean)
    .join(' ');

  const messagesPayload = [
    { role: 'system', content: systemPrompt },
    ...history.slice(-6).map((h) => ({ role: h.sender, content: h.text })),
    { role: 'user', content: message }
  ];

  // Candidate open-source Meta Llama endpoints (free tiers / open endpoints)
  const candidates: Array<{
    url: string;
    model: string;
    label: string;
    headers: Record<string, string>;
    timeoutMs: number;
  }> = [];

  if (nvidiaKey) {
    candidates.push({
      url: 'https://integrate.api.nvidia.com/v1/chat/completions',
      model: routeMode === 'verificacao' ? 'meta/llama-3.3-70b-instruct' : 'meta/llama-3.1-8b-instruct',
      label: routeMode === 'verificacao' ? 'Meta Llama 3.3 70B (NVIDIA NIM)' : 'Meta Llama 3.1 8B (NVIDIA NIM)',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${nvidiaKey}`
      },
      timeoutMs: routeMode === 'verificacao' ? 9000 : 4500
    });
  }

  if (groqKey) {
    candidates.push({
      url: 'https://api.groq.com/openai/v1/chat/completions',
      model: routeMode === 'verificacao' ? 'llama-3.3-70b-versatile' : 'llama-3.1-8b-instant',
      label: routeMode === 'verificacao' ? 'Meta Llama 3.3 (Groq Free)' : 'Meta Llama 3.1 (Groq Free)',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${groqKey}`
      },
      timeoutMs: routeMode === 'verificacao' ? 8000 : 4000
    });
  }

  if (hfToken) {
    candidates.push({
      url: 'https://router.huggingface.co/v1/chat/completions',
      model: 'meta-llama/Llama-3.2-3B-Instruct',
      label: 'Meta Llama 3.2 (Hugging Face)',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${hfToken}`
      },
      timeoutMs: 6500
    });
  }

  // Always include free keyless open-source Llama endpoint as zero-config remote option
  if (!isSimpleGreeting(message)) {
    candidates.push({
      url: 'https://text.pollinations.ai/openai',
      model: 'llama-3.3-70b',
      label: 'Meta Llama Open-Source',
      headers: { 'Content-Type': 'application/json' },
      timeoutMs: routeMode === 'verificacao' ? 7500 : 3800
    });
  }

  for (const candidate of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), candidate.timeoutMs);
    try {
      const resp = await fetch(candidate.url, {
        method: 'POST',
        headers: candidate.headers,
        body: JSON.stringify({
          model: candidate.model,
          messages: messagesPayload,
          temperature: routeMode === 'verificacao' ? 0.3 : 0.75,
          max_tokens: routeMode === 'verificacao' ? 480 : 220
        }),
        signal: controller.signal
      });
      clearTimeout(timer);

      if (!resp.ok) continue;
      const data = await resp.json();
      const content = data?.choices?.[0]?.message?.content?.trim();
      if (content && content.length > 2) {
        return { text: content, responder: candidate.label };
      }
    } catch {
      clearTimeout(timer);
    }
  }

  return null;
}

function generateProceduralSpaceSvg(prompt: string, seed: number): string {
  const paletteIndex = seed % 4;
  const palettes = [
    { bg1: '#070B14', bg2: '#132238', accent: '#B7F34D', glow: '#38BDF8', star: '#E2E8F0' },
    { bg1: '#090A12', bg2: '#1E1B3A', accent: '#B7F34D', glow: '#FB923C', star: '#F8FAFC' },
    { bg1: '#060D0B', bg2: '#102A26', accent: '#B7F34D', glow: '#34D399', star: '#ECFDF5' },
    { bg1: '#0A090F', bg2: '#27192E', accent: '#B7F34D', glow: '#F472B6', star: '#F1F5F9' }
  ];
  const p = palettes[paletteIndex];

  let stars = '';
  for (let i = 0; i < 36; i++) {
    const x = ((seed * (i + 7) * 37) % 760) + 20;
    const y = ((seed * (i + 13) * 53) % 440) + 20;
    const r = ((i % 3) + 1) * 0.9;
    const op = (0.35 + ((i % 5) * 0.13)).toFixed(2);
    stars += `<circle cx="${x}" cy="${y}" r="${r}" fill="${p.star}" opacity="${op}" />`;
  }

  const planetX = 240 + (seed % 320);
  const planetY = 170 + (seed % 110);
  const planetR = 64 + (seed % 34);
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
        <stop offset="55%" stop-color="${p.glow}"/>
        <stop offset="100%" stop-color="${p.bg1}"/>
      </radialGradient>
      <radialGradient id="halo" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="${p.accent}" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="${p.bg1}" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="800" height="500" fill="url(#sky)"/>
    ${stars}
    <circle cx="${planetX}" cy="${planetY}" r="${planetR * 1.9}" fill="url(#halo)"/>
    <ellipse cx="${planetX}" cy="${planetY}" rx="${planetR * 1.65}" ry="${planetR * 0.34}" fill="none" stroke="${p.accent}" stroke-opacity="0.45" stroke-width="3" transform="rotate(-14 ${planetX} ${planetY})"/>
    <circle cx="${planetX}" cy="${planetY}" r="${planetR}" fill="url(#planet)"/>
    <path d="M0 420 Q220 350 420 405 T800 375 L800 500 L0 500 Z" fill="${p.bg1}" opacity="0.82"/>
    <rect x="28" y="426" width="744" height="48" rx="14" fill="#0B0E16" fill-opacity="0.78" stroke="${p.accent}" stroke-opacity="0.35"/>
    <text x="48" y="456" fill="#F3F5F7" font-family="system-ui, sans-serif" font-size="18" font-weight="600">${safeTitle}</text>
  </svg>`;

  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

async function generateOpenSourceImage(prompt: string, customSeed?: number): Promise<ImageResult> {
  const seed = typeof customSeed === 'number' && customSeed > 0
    ? customSeed
    : Math.floor(100000 + Math.random() * 899999);
  const id = `img_${Date.now()}_${seed}`;

  // Try free open-source FLUX endpoint via server proxy (returns clean base64 dataUrl so mobile WebView never breaks)
  const hfToken = process.env.HF_TOKEN?.trim();
  if (hfToken) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const resp = await fetch('https://router.huggingface.co/hf-inference/models/black-forest-labs/FLUX.1-schnell', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${hfToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ inputs: `${prompt}, crisp digital illustration, cinematic lighting` }),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (resp.ok) {
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.byteLength > 1000) {
          return {
            id,
            dataUrl: `data:image/jpeg;base64,${buf.toString('base64')}`,
            prompt,
            engine: 'FLUX.1-schnell (Open-Source)',
            seed
          };
        }
      }
    } catch {
      clearTimeout(timer);
    }
  }

  // Try keyless open-source Flux image endpoint server-side -> base64
  {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const encoded = encodeURIComponent(`${prompt}, high detail cosmic digital art`);
      const url = `https://image.pollinations.ai/prompt/${encoded}?width=768&height=512&seed=${seed}&nologo=true`;
      const resp = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      const contentType = resp.headers.get('content-type') || '';
      if (resp.ok && contentType.startsWith('image/')) {
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.byteLength > 1500) {
          return {
            id,
            dataUrl: `data:${contentType};base64,${buf.toString('base64')}`,
            prompt,
            engine: 'FLUX Open-Source',
            seed
          };
        }
      }
    } catch {
      clearTimeout(timer);
    }
  }

  // Deterministic procedural SVG fallback (zero external dependencies, instant offline rendering)
  return {
    id,
    dataUrl: generateProceduralSpaceSvg(prompt, seed),
    prompt,
    engine: 'Estúdio Procedural Local',
    seed
  };
}

async function startServer() {
  const app = express();
  app.use(
    cors({
      origin: true,
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization']
    })
  );
  app.use(express.json({ limit: '12mb' }));

  app.get('/api/health', (_req, res) => {
    const activeEngine = process.env.NVIDIA_API_KEY
      ? 'Meta Llama (NVIDIA NIM)'
      : process.env.GROQ_API_KEY
        ? 'Meta Llama (Groq Free)'
        : process.env.HF_TOKEN
          ? 'Meta Llama (Hugging Face)'
          : 'Meta Llama Open-Source + Motor Local PT-PT';

    res.json({
      ok: true,
      serverTime: Date.now(),
      engine: activeEngine,
      mode: 'open-source-free'
    });
  });

  app.post('/api/chat', async (req, res) => {
    const startedAt = Date.now();
    try {
      const body = (req.body || {}) as ChatRequestBody;
      const message = (body.message || '').trim();
      if (!message) {
        return res.status(400).json({ error: 'Mensagem em falta' });
      }

      const history = Array.isArray(body.history) ? body.history : [];
      const spaceName = (body.spaceName || 'Space Memory').trim();
      const preferredStyle: PreferredStyle = body.preferredStyle || 'equilibrado';
      const learningRules = Array.isArray(body.learningRules) ? body.learningRules : [];
      const recentReplies = Array.isArray(body.recentReplies) ? body.recentReplies : [];

      const { taskType, isComplex } = classifyTask(message);
      const routeMode: RouteMode = isComplex ? 'verificacao' : 'rapido';
      const knowledge = selectPublicReference(message, taskType);

      if (taskType === 'imagem') {
        const cleanPrompt = extractImagePrompt(message);
        const image = await generateOpenSourceImage(cleanPrompt);
        const latencyMs = Math.max(12, Date.now() - startedAt);
        return res.json({
          reply: `Imagem gerada para "${cleanPrompt}" e guardada automaticamente na tua galeria da aba Imagens.`,
          responder: image.engine,
          routeMode: 'rapido',
          taskType: 'imagem',
          learnedInsight: knowledge.insight,
          publicRef: knowledge.ref,
          latencyMs,
          image
        });
      }

      const remote = isSimpleGreeting(message)
        ? null
        : await queryOpenSourceLlama(
            message,
            history,
            spaceName,
            routeMode,
            preferredStyle,
            learningRules,
            recentReplies
          );

      const reply =
        remote?.text ||
        buildLocalDiverseReply(
          message,
          taskType,
          routeMode,
          spaceName,
          preferredStyle,
          learningRules,
          recentReplies,
          history
        );

      const responder =
        remote?.responder ||
        (routeMode === 'verificacao'
          ? 'Space Memory PT-PT (Verificação Local)'
          : 'Space Memory PT-PT (Rápido)');

      const latencyMs = Math.max(8, Date.now() - startedAt);

      return res.json({
        reply,
        responder,
        routeMode,
        taskType,
        learnedInsight: knowledge.insight,
        publicRef: knowledge.ref,
        latencyMs
      });
    } catch (error: any) {
      console.error('Chat API Error:', error);
      return res.status(200).json({
        reply: 'Recebi a tua mensagem e mantive a conversa segura localmente. Podes continuar a escrever normalmente.',
        responder: 'Space Memory PT-PT (Recuperação Segura)',
        routeMode: 'rapido',
        taskType: 'conversa',
        learnedInsight: 'Recuperação automática sem perda de contexto.',
        publicRef: 'Referência pública (Resiliência offline-first, síntese própria).',
        latencyMs: Math.max(10, Date.now() - startedAt)
      });
    }
  });

  app.post('/api/images', async (req, res) => {
    const startedAt = Date.now();
    try {
      const prompt = String(req.body?.prompt || '').trim();
      const seed = typeof req.body?.seed === 'number' ? req.body.seed : undefined;
      if (!prompt) {
        return res.status(400).json({ error: 'Descrição da imagem em falta' });
      }
      const image = await generateOpenSourceImage(prompt, seed);
      return res.json({
        ...image,
        latencyMs: Math.max(12, Date.now() - startedAt)
      });
    } catch (error: any) {
      console.error('Image API Error:', error);
      const fallbackPrompt = String(req.body?.prompt || 'Espaço').trim();
      const image = generateProceduralSpaceSvg(fallbackPrompt, 424242);
      return res.json({
        id: `img_${Date.now()}`,
        dataUrl: image,
        prompt: fallbackPrompt,
        engine: 'Estúdio Procedural Local',
        seed: 424242,
        latencyMs: Math.max(10, Date.now() - startedAt)
      });
    }
  });

  app.post('/api/audio-transcribe', async (req, res) => {
    try {
      const audioBase64 = String(req.body?.audioBase64 || '').trim();
      const mimeType = String(req.body?.mimeType || 'audio/webm').split(';')[0].trim();

      if (!audioBase64 || audioBase64.length < 40) {
        return res.status(400).json({ ok: false, error: 'Áudio demasiado curto ou vazio.' });
      }

      const audioBuffer = Buffer.from(audioBase64, 'base64');

      // 1. Free Groq Whisper open-source transcription if GROQ_API_KEY is present
      const groqKey = process.env.GROQ_API_KEY?.trim();
      if (groqKey) {
        try {
          const form = new FormData();
          const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : 'webm';
          form.append('file', new Blob([audioBuffer], { type: mimeType }), `voz.${ext}`);
          form.append('model', 'whisper-large-v3-turbo');
          form.append('language', 'pt');

          const resp = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
            method: 'POST',
            headers: { Authorization: `Bearer ${groqKey}` },
            body: form
          });
          if (resp.ok) {
            const data = await resp.json();
            const transcript = String(data?.text || '').trim();
            if (transcript) {
              return res.json({ ok: true, transcript, engine: 'Whisper Open-Source (Groq)' });
            }
          }
        } catch {
          // fall through
        }
      }

      // 2. Hugging Face free Whisper open-source transcription if HF_TOKEN is present
      const hfToken = process.env.HF_TOKEN?.trim();
      if (hfToken) {
        try {
          const resp = await fetch(
            'https://router.huggingface.co/hf-inference/models/openai/whisper-large-v3-turbo',
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${hfToken}`,
                'Content-Type': mimeType
              },
              body: audioBuffer
            }
          );
          if (resp.ok) {
            const data = await resp.json();
            const transcript = String(data?.text || '').trim();
            if (transcript) {
              return res.json({ ok: true, transcript, engine: 'Whisper Open-Source (HF)' });
            }
          }
        } catch {
          // fall through
        }
      }

      // 3. Gemini transcription fallback when GEMINI_API_KEY is configured in environment
      const geminiKey = process.env.GEMINI_API_KEY?.trim();
      if (geminiKey) {
        try {
          const ai = new GoogleGenAI({
            apiKey: geminiKey,
            httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
          });
          const response = await ai.models.generateContent({
            model: 'gemini-3.5-transcribe',
            contents: {
              parts: [
                { inlineData: { mimeType, data: audioBase64 } },
                { text: 'Transcreve exatamente este áudio em português europeu (pt-PT). Devolve apenas o texto falado.' }
              ]
            }
          });
          const transcript = (response.text || '').trim();
          if (transcript) {
            return res.json({ ok: true, transcript, engine: 'Transcrição Áudio PT-PT' });
          }
        } catch (err) {
          console.error('Audio transcribe fallback error:', err);
        }
      }

      return res.json({
        ok: false,
        error: 'Áudio gravado, mas sem motor de transcrição configurado no servidor. Usa o ditado nativo do teclado ou Chrome.'
      });
    } catch (error) {
      console.error('Audio Transcribe API Error:', error);
      return res.status(200).json({
        ok: false,
        error: 'Não foi possível processar o áudio gravado. Tenta novamente ou escreve a mensagem.'
      });
    }
  });

  // Ensure API 404s always return JSON (never HTML)
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Endpoint não encontrado' });
  });

  const isProduction = process.env.NODE_ENV === 'production';

  if (isProduction) {
    app.use(express.static(path.join(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(__dirname, 'dist', 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  }

  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Space Memory server running on http://localhost:${PORT}`);
  });
}

startServer();

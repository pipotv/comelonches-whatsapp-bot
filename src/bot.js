import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  Browsers,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcodeTerminal from 'qrcode-terminal';
import QRCode from 'qrcode';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { getAiResponse } from './gemini.js';
import { config } from './config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const AUTH_FOLDER = path.resolve(__dirname, '../auth_info_baileys');

// Estado global de la conexión del bot
export const botState = {
  status: 'disconnected', // 'disconnected' | 'waiting_qr' | 'connected'
  qrString: null,
  qrDataUrl: null,
  user: null,
  lastActivity: null,
  messagesCount: 0,
  logs: [],
};

export function addBotLog(message) {
  const timestamp = new Date().toLocaleTimeString();
  const logEntry = `[${timestamp}] ${message}`;
  console.log(logEntry);
  botState.logs.unshift(logEntry);
  if (botState.logs.length > 50) botState.logs.pop();
}

let sock = null;
let isStarting = false;
let reconnectTimer = null;
let consecutiveFailures = 0;

// Última versión verificada y funcional de WhatsApp Web (evita degradar a versiones viejas que dan error 405)
let cachedWaVersion = [2, 3000, 1056908692];

/**
 * Obtiene la versión más reciente de WhatsApp Web desde múltiples fuentes confiables.
 * Nunca degrada a una versión más antigua que cachedWaVersion.
 */
async function resolveWhatsAppVersion() {
  // 1. Fuente principal: repositorio público wppconnect/wa-version (actualizado a diario en GitHub CDN)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(
      'https://raw.githubusercontent.com/wppconnect-team/wa-version/main/versions.json',
      { signal: controller.signal }
    );
    clearTimeout(timer);

    if (res.ok) {
      const json = await res.json();
      const match = String(json?.currentVersion || '').match(/(\d+)\.(\d+)\.(\d+)/);
      if (match) {
        const parsed = [Number(match[1]), Number(match[2]), Number(match[3])];
        if (parsed[2] >= cachedWaVersion[2]) {
          cachedWaVersion = parsed;
          return { version: parsed, isLatest: true, source: 'wppconnect' };
        }
      }
    }
  } catch (err) {
    console.warn('⚠️ [WA Version] No se pudo leer wppconnect:', err.message);
  }

  // 2. Respaldo: consulta directa a WhatsApp Web (solo aceptar si isLatest === true y es >= cachedWaVersion)
  try {
    const waInfo = await fetchLatestWaWebVersion();
    if (waInfo?.isLatest && Array.isArray(waInfo.version) && waInfo.version[2] >= cachedWaVersion[2]) {
      cachedWaVersion = waInfo.version;
      return { version: waInfo.version, isLatest: true, source: 'wa-web' };
    }
  } catch (err) {
    console.warn('⚠️ [WA Version] Error en fetchLatestWaWebVersion:', err.message);
  }

  // 3. Respaldo: Baileys repo (solo si es más nueva que la versión cacheada)
  try {
    const baileysInfo = await fetchLatestBaileysVersion();
    if (Array.isArray(baileysInfo?.version) && baileysInfo.version[2] > cachedWaVersion[2]) {
      cachedWaVersion = baileysInfo.version;
      return { version: baileysInfo.version, isLatest: true, source: 'baileys' };
    }
  } catch (err) {
    console.warn('⚠️ [WA Version] Error en fetchLatestBaileysVersion:', err.message);
  }

  // 4. Fallback seguro: usar la última versión conocida que sí funciona (nunca la versión vieja que da 405)
  return { version: cachedWaVersion, isLatest: true, source: 'cache' };
}

function scheduleReconnect(delayMs) {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startWhatsAppBot();
  }, delayMs);
}

/**
 * Inicia o reinicia la conexión con WhatsApp Web
 */
export async function startWhatsAppBot() {
  if (isStarting) return;
  isStarting = true;

  try {
    addBotLog('🔄 Inicializando cliente de WhatsApp...');
    botState.status = 'disconnected';

    // Cargar credenciales guardadas
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_FOLDER);

    // Obtener la versión REAL más reciente de WhatsApp Web (evita error 405 por versión desactualizada)
    const { version, isLatest, source } = await resolveWhatsAppVersion();
    addBotLog(`📦 Usando WhatsApp Web v${version.join('.')} (Fuente: ${source}, Actualizada: ${isLatest})`);

    // Crear socket de conexión con logger silencioso para mantener la consola limpia
    sock = makeWASocket({
      version,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false, // Lo manejamos nosotros para mayor control
      auth: state,
      browser: Browsers.ubuntu('Chrome'),
      syncFullHistory: false,
    });

    // Guardar credenciales automáticamente en cada actualización
    sock.ev.on('creds.update', saveCreds);

    // Manejador de eventos de conexión y código QR
    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        consecutiveFailures = 0;
        botState.status = 'waiting_qr';
        botState.qrString = qr;
        
        try {
          botState.qrDataUrl = await QRCode.toDataURL(qr);
        } catch (err) {
          console.error('Error generando QR data URL:', err);
        }

        console.log('\n======================================================');
        console.log('📱 ESCANEA ESTE CÓDIGO QR CON TU WHATSAPP:');
        console.log('   (WhatsApp > Ajustes/Tres Puntos > Dispositivos Vinculados > Vincular)');
        console.log(`   O abre en tu navegador: http://localhost:${config.port}`);
        console.log('======================================================\n');
        qrcodeTerminal.generate(qr, { small: true });
      }

      if (connection === 'close') {
        const statusCode = (lastDisconnect?.error)?.output?.statusCode;
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

        botState.status = 'disconnected';
        botState.qrString = null;
        botState.qrDataUrl = null;
        botState.user = null;

        consecutiveFailures++;
        const backoffMs = Math.min(3000 * Math.pow(1.5, Math.max(0, consecutiveFailures - 1)), 60000);

        addBotLog(`⚠️ Conexión cerrada. Código: ${statusCode}. Reconectando en ${Math.round(backoffMs / 1000)}s...`);

        if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
          addBotLog('🔄 Sesión desvinculada. Limpiando credenciales y generando nuevo QR automáticamente...');
          try {
            if (fs.existsSync(AUTH_FOLDER)) {
              fs.rmSync(AUTH_FOLDER, { recursive: true, force: true });
            }
          } catch (e) {
            console.error('Error limpiando auth folder:', e);
          }
          consecutiveFailures = 0;
          scheduleReconnect(2000);
        } else if (shouldReconnect) {
          scheduleReconnect(backoffMs);
        } else {
          scheduleReconnect(5000);
        }
      } else if (connection === 'open') {
        consecutiveFailures = 0;
        botState.status = 'connected';
        botState.qrString = null;
        botState.qrDataUrl = null;
        botState.user = sock.user;

        addBotLog(`✅ ¡Bot de WhatsApp CONECTADO exitosamente!`);
        addBotLog(`📱 Conectado como: ${sock.user?.name || 'Comelonches'} (${sock.user?.id?.split(':')[0]})`);
        addBotLog(`🚀 Listo para responder mensajes de clientes automáticamente.`);
      }
    });

    // Buffer de mensajes entrantes por usuario para agrupar ráfagas rápidas (ej. "Llevo 8 llamadas" + "No me contestan")
    const userMessageBuffers = new Map();
    const processingJids = new Set();
    const botSentMessageIds = new Set();
    const humanTakeoverUntil = new Map();
    const DEBOUNCE_WAIT_MS = 4500; // Espera 4.5 segundos tras el último mensaje para responder una sola vez
    const HUMAN_TAKEOVER_PAUSE_MS = 15 * 60 * 1000; // Pausa de 15 min si el personal humano responde manualmente en ese chat

    function rememberBotMessageId(msgId) {
      if (!msgId) return;
      botSentMessageIds.add(msgId);
      if (botSentMessageIds.size > 200) {
        const firstId = botSentMessageIds.values().next().value;
        botSentMessageIds.delete(firstId);
      }
    }

    function scheduleBufferFlush(jid, delayMs = DEBOUNCE_WAIT_MS) {
      const buffer = userMessageBuffers.get(jid);
      if (!buffer) return;

      if (buffer.timer) {
        clearTimeout(buffer.timer);
      }

      buffer.timer = setTimeout(async () => {
        // Si ya hay una respuesta en curso para este cliente, esperar un momento para no responder duplicado ni en paralelo
        if (processingJids.has(jid)) {
          scheduleBufferFlush(jid, 1500);
          return;
        }

        // Si un humano tomó el chat mientras esperaba, cancelar respuesta automática
        const pausedUntil = humanTakeoverUntil.get(jid) || 0;
        if (Date.now() < pausedUntil) {
          userMessageBuffers.delete(jid);
          return;
        }

        const currentBuffer = userMessageBuffers.get(jid);
        if (!currentBuffer || currentBuffer.messages.length === 0) return;

        userMessageBuffers.delete(jid);
        processingJids.add(jid);

        const fullMessageText = currentBuffer.messages.join('\n').trim();
        const finalSenderName = currentBuffer.senderName || 'Cliente';

        try {
          // 1. Indicar que el bot está escribiendo
          await sock.sendPresenceUpdate('composing', jid);

          // 2. Pequeño retardo natural para simular escritura humana
          if (config.bot.typingDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, config.bot.typingDelayMs));
          }

          // Verificar nuevamente que no haya intervenido un humano durante el retardo
          if (Date.now() < (humanTakeoverUntil.get(jid) || 0)) {
            await sock.sendPresenceUpdate('paused', jid);
            return;
          }

          // 3. Obtener respuesta de IA (procesando el mensaje completo agrupado)
          const replyText = await getAiResponse(jid, fullMessageText, finalSenderName);

          // 4. Detener indicador de escribiendo
          await sock.sendPresenceUpdate('paused', jid);

          // 5. Enviar mensaje de respuesta único al cliente y registrar su ID
          if (replyText) {
            const sentMsg = await sock.sendMessage(jid, { text: replyText });
            rememberBotMessageId(sentMsg?.key?.id);
            addBotLog(`🤖 Respuesta enviada a ${finalSenderName}: "${replyText.substring(0, 60)}..."`);
          }
        } catch (error) {
          console.error(`❌ Error enviando respuesta a ${jid}:`, error);
        } finally {
          processingJids.delete(jid);
          // Si llegaron nuevos mensajes mientras se generaba la respuesta anterior, procesarlos ahora en orden
          if (userMessageBuffers.has(jid)) {
            scheduleBufferFlush(jid, 2000);
          }
        }
      }, delayMs);
    }

    // Manejador de mensajes entrantes
    sock.ev.on('messages.upsert', async (m) => {
      // Solo nos interesan mensajes nuevos en tiempo real ('notify')
      if (m.type !== 'notify') return;

      for (const msg of m.messages) {
        const jid = msg.key.remoteJid;

        // Ignorar actualizaciones de estados, broadcasts o grupos
        if (!jid || jid === 'status@broadcast' || jid.endsWith('@g.us')) continue;

        // Detectar si un humano del equipo respondió manualmente desde el celular de Comelonches
        if (msg.key.fromMe) {
          const msgId = msg.key.id;
          const isManualText = Boolean(
            msg.message?.conversation || msg.message?.extendedTextMessage?.text
          );
          if (isManualText && !botSentMessageIds.has(msgId)) {
            humanTakeoverUntil.set(jid, Date.now() + HUMAN_TAKEOVER_PAUSE_MS);
            const pendingBuffer = userMessageBuffers.get(jid);
            if (pendingBuffer?.timer) clearTimeout(pendingBuffer.timer);
            userMessageBuffers.delete(jid);
            addBotLog(`👤 Respuesta manual detectada para ${jid.split('@')[0]}. Bot pausado 15 min en este chat.`);
          }
          continue;
        }

        // Si el equipo humano está atendiendo este chat manualmente, no interrumpir
        if (Date.now() < (humanTakeoverUntil.get(jid) || 0)) {
          continue;
        }

        // Extraer texto del mensaje
        const messageContent =
          msg.message?.conversation ||
          msg.message?.extendedTextMessage?.text ||
          msg.message?.imageMessage?.caption ||
          msg.message?.videoMessage?.caption;

        if (!messageContent || typeof messageContent !== 'string') {
          continue;
        }

        const cleanText = messageContent.trim();
        if (!cleanText) continue;

        const senderName = msg.pushName || 'Cliente';
        const senderPhone = jid.split('@')[0];

        addBotLog(`📩 Mensaje recibido de ${senderName} (${senderPhone}): "${cleanText}"`);
        botState.messagesCount++;
        botState.lastActivity = new Date().toLocaleTimeString();

        // Obtener o crear buffer para este usuario
        if (!userMessageBuffers.has(jid)) {
          userMessageBuffers.set(jid, {
            messages: [],
            senderName,
            timer: null,
          });
        }

        const buffer = userMessageBuffers.get(jid);
        buffer.messages.push(cleanText);
        if (senderName && senderName !== 'Cliente') {
          buffer.senderName = senderName;
        }

        // Programar procesamiento agrupado tras 4.5 segundos de inactividad (evita respuestas duplicadas)
        scheduleBufferFlush(jid, DEBOUNCE_WAIT_MS);
      }
    });
  } catch (error) {
    console.error('❌ Error al iniciar el bot de WhatsApp:', error);
    scheduleReconnect(5000);
  } finally {
    isStarting = false;
  }
}

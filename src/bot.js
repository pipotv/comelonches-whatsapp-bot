import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcodeTerminal from 'qrcode-terminal';
import QRCode from 'qrcode';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { getAiResponse } from './gemini.js';
import { config } from './config.js';
import { useSupabaseAuthState } from './supabaseAuth.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const AUTH_FOLDER = path.resolve(__dirname, '../auth_info_baileys');

// Estado global de la conexión del bot
export const botState = {
  status: 'disconnected', // 'disconnected' | 'waiting_qr' | 'connected'
  storage: 'local', // 'supabase' | 'local'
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

/**
 * Inicia o reinicia la conexión con WhatsApp Web
 */
export async function startWhatsAppBot() {
  try {
    addBotLog('🔄 Inicializando cliente de WhatsApp...');
    botState.status = 'disconnected';

    // Limpiar listeners del socket anterior si existía (evita fugas de memoria)
    if (sock) {
      try {
        sock.ev.removeAllListeners();
      } catch {}
    }

    // Cargar credenciales guardadas (Supabase persistente si está configurado; disco local como respaldo)
    let state;
    let saveCreds;
    let clearSession;

    if (config.supabase.url && config.supabase.key) {
      try {
        const supaAuth = await useSupabaseAuthState({
          url: config.supabase.url,
          key: config.supabase.key,
          table: config.supabase.table,
        });
        state = supaAuth.state;
        saveCreds = supaAuth.saveCreds;
        clearSession = supaAuth.clearState;
        botState.storage = 'supabase';
        addBotLog(`💾 Sesión persistente en Supabase activa (${supaAuth.loadedCount} registros cargados)`);
      } catch (supaErr) {
        addBotLog(`⚠️ Error conectando a Supabase (${supaErr.message}). Usando disco local temporal.`);
      }
    }

    if (!state) {
      const localAuth = await useMultiFileAuthState(AUTH_FOLDER);
      state = localAuth.state;
      saveCreds = localAuth.saveCreds;
      clearSession = async () => {
        if (fs.existsSync(AUTH_FOLDER)) {
          fs.rmSync(AUTH_FOLDER, { recursive: true, force: true });
        }
      };
      botState.storage = 'local';
    }

    const { version, isLatest } = await fetchLatestBaileysVersion();
    addBotLog(`📦 Usando Baileys v${version.join('.')} (Última versión: ${isLatest})`);

    // Crear socket de conexión con logger silencioso para mantener la consola limpia
    sock = makeWASocket({
      version,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false, // Lo manejamos nosotros para mayor control
      auth: state,
      browser: ['Comelonches Bot', 'Chrome', '1.0.0'],
      syncFullHistory: false,
    });

    // Guardar credenciales automáticamente en cada actualización
    sock.ev.on('creds.update', saveCreds);

    // Manejador de eventos de conexión y código QR
    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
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

        addBotLog(`⚠️ Conexión cerrada. Código: ${statusCode}. Reconectando: ${shouldReconnect}`);

        if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
          addBotLog('🔄 Sesión desvinculada. Limpiando credenciales y generando nuevo QR automáticamente...');
          try {
            await clearSession();
          } catch (e) {
            console.error('Error limpiando sesión:', e);
          }
          setTimeout(() => startWhatsAppBot(), 2000);
        } else if (shouldReconnect) {
          setTimeout(() => startWhatsAppBot(), 3000);
        } else {
          setTimeout(() => startWhatsAppBot(), 5000);
        }
      } else if (connection === 'open') {
        botState.status = 'connected';
        botState.qrString = null;
        botState.qrDataUrl = null;
        botState.user = sock.user;

        addBotLog(`✅ ¡Bot de WhatsApp CONECTADO exitosamente!`);
        addBotLog(`📱 Conectado como: ${sock.user?.name || 'Comelonches'} (${sock.user?.id?.split(':')[0]})`);
        addBotLog(`🚀 Listo para responder mensajes de clientes automáticamente.`);
      }
    });

    // Buffer de mensajes entrantes por usuario para agrupar ráfagas rápidas (ej. "Hola" y luego "buenas tardes")
    const userMessageBuffers = new Map();
    const DEBOUNCE_WAIT_MS = 2500; // Espera 2.5 segundos tras el último mensaje para responder una sola vez

    // Manejador de mensajes entrantes
    sock.ev.on('messages.upsert', async (m) => {
      // Solo nos interesan mensajes nuevos en tiempo real ('notify')
      if (m.type !== 'notify') return;

      for (const msg of m.messages) {
        // Ignorar mensajes enviados por el propio bot para evitar bucles
        if (msg.key.fromMe) continue;

        const jid = msg.key.remoteJid;

        // Ignorar actualizaciones de estados o broadcasts
        if (!jid || jid === 'status@broadcast') continue;

        // Si es un grupo, ignorar para solo responder chats individuales
        if (jid.endsWith('@g.us')) {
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

        // Cancelar el temporizador anterior si el usuario sigue enviando mensajes
        if (buffer.timer) {
          clearTimeout(buffer.timer);
        }

        // Programar procesamiento agrupado tras 2.5 segundos de inactividad
        buffer.timer = setTimeout(async () => {
          userMessageBuffers.delete(jid);
          const fullMessageText = buffer.messages.join('\n').trim();
          const finalSenderName = buffer.senderName || 'Cliente';

          try {
            // 1. Indicar que el bot está escribiendo
            await sock.sendPresenceUpdate('composing', jid);

            // 2. Pequeño retardo natural para simular escritura humana
            if (config.bot.typingDelayMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, config.bot.typingDelayMs));
            }

            // 3. Obtener respuesta de IA (procesando el mensaje completo agrupado)
            const replyText = await getAiResponse(jid, fullMessageText, finalSenderName);

            // 4. Detener indicador de escribiendo
            await sock.sendPresenceUpdate('paused', jid);

            // 5. Enviar mensaje de respuesta único al cliente
            await sock.sendMessage(jid, { text: replyText });
            addBotLog(`🤖 Respuesta enviada a ${finalSenderName}: "${replyText.substring(0, 60)}..."`);
          } catch (error) {
            console.error(`❌ Error enviando respuesta a ${jid}:`, error);
          }
        }, DEBOUNCE_WAIT_MS);
      }
    });
  } catch (error) {
    console.error('❌ Error al iniciar el bot de WhatsApp:', error);
    setTimeout(() => startWhatsAppBot(), 5000);
  }
}

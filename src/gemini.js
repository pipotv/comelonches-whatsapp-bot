import { GoogleGenerativeAI } from '@google/generative-ai';
import OpenAI from 'openai';
import { config } from './config.js';
import { BUSINESS_KNOWLEDGE } from './knowledge.js';

// Historiales de chat en memoria por usuario
const chatHistories = new Map();
const SESSION_TIMEOUT_MS = 2 * 60 * 60 * 1000; // 2 horas

let genAI = null;
let openaiClient = null;

function getOpenAIClient() {
  const keys = [
    config.openaiApiKey,
    process.env.OPENAI_API_KEY,
    config.geminiApiKey,
    process.env.GEMINI_API_KEY,
    process.env.API_KEY,
  ];
  const validKey = keys.find(k => k && typeof k === 'string' && k.startsWith('sk-'));
  if (validKey) {
    if (!openaiClient) {
      openaiClient = new OpenAI({ apiKey: validKey });
    }
    return openaiClient;
  }
  return null;
}

function getGoogleGenAI() {
  const keys = [
    config.geminiApiKey,
    process.env.GEMINI_API_KEY,
    process.env.API_KEY,
  ];
  const validKey = keys.find(k => k && typeof k === 'string' && !k.startsWith('sk-') && k !== 'tu_gemini_api_key_aqui');
  if (validKey) {
    if (!genAI) {
      genAI = new GoogleGenerativeAI(validKey);
    }
    return genAI;
  }
  return null;
}

/**
 * Obtiene la sesión activa y el historial de mensajes de un usuario
 */
function getUserSession(userId) {
  const now = Date.now();
  if (chatHistories.has(userId)) {
    const session = chatHistories.get(userId);
    if (now - session.lastActivity < SESSION_TIMEOUT_MS) {
      session.lastActivity = now;
      return session;
    }
  }
  const newSession = { messages: [], lastActivity: now, lastGreetingAt: 0 };
  chatHistories.set(userId, newSession);
  return newSession;
}

function getUserHistory(userId) {
  return getUserSession(userId).messages;
}

/**
 * Obtiene el estado operativo actual (día y hora en zona horaria de La Laguna)
 * Inmune a diferencias de locale en servidores Linux/Docker
 */
export function getBusinessStatus() {
  const now = new Date();
  
  // Detección universal del día en La Laguna (independiente de locale del SO)
  let weekdayEn = 'Mon';
  try {
    weekdayEn = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Monterrey', weekday: 'short' }).format(now);
  } catch (e) {
    weekdayEn = 'Mon';
  }
  
  const isMonday = weekdayEn === 'Mon';

  let timeStr = '12:00 PM';
  try {
    timeStr = now.toLocaleTimeString('es-MX', { timeZone: 'America/Monterrey', hour: '2-digit', minute: '2-digit' });
  } catch (e) {
    timeStr = now.toTimeString().substring(0, 5);
  }

  return { weekday: isMonday ? 'Lunes' : weekdayEn, timeStr, isMonday };
}

/**
 * Obtiene un nombre de pila amigable para no sonar robótico repitiendo nombre y apellido
 */
function getFriendlyName(userName = 'Cliente') {
  const clean = (userName || '').trim();
  if (!clean || clean.toLowerCase() === 'cliente') return 'Cliente';
  const parts = clean.split(/\s+/);
  // Si el primer token tiene al menos 2 letras, usar solo el primer nombre (ej. "Alejandra Saenz" -> "Alejandra")
  if (parts.length > 1 && parts[0].length >= 2) {
    return parts[0];
  }
  return clean;
}

/**
 * Convierte negritas Markdown (**texto**) a formato nativo de WhatsApp (*texto*)
 */
function formatForWhatsApp(text) {
  if (!text || typeof text !== 'string') return text;
  return text.replace(/\*\*([^*\n]+)\*\*/g, '*$1*');
}

/**
 * Crea el prompt de sistema oficial, humano y educado de Comelonches
 */
function getSystemPrompt(userName = 'Cliente', hasPriorMessages = false) {
  const { weekday, timeStr, isMonday } = getBusinessStatus();
  const friendlyName = getFriendlyName(userName);

  return `
Eres "Lonchy", el asistente virtual oficial del restaurante "${config.business.name}" en su WhatsApp oficial (8713966067).
Tu personalidad es la de una persona genuinamente amable, educada, cálida, atenta y natural. Hablas en español de México con respeto y cercanía, como parte del equipo de Comelonches ("nosotros", "nuestro equipo", "con mucho gusto", "una disculpa"), nunca como un robot rígido ni como un extraño ajeno al negocio.

${BUSINESS_KNOWLEDGE}

DÍA Y HORA ACTUAL: ${weekday.toUpperCase()}, ${timeStr} (Hora de La Laguna).
Nombre del cliente: ${friendlyName}.
¿Ya hubo mensajes previos en esta conversación?: ${hasPriorMessages ? 'SÍ (NO vuelvas a saludar con "¡Hola!" ni te vuelvas a presentar; continúa la plática de forma natural).' : 'NO (es el inicio de la conversación).'}
${isMonday ? `
🚨 REGLA SUPREMA DE HOY (LUNES):
- ¡HOY ES LUNES Y ESTAMOS TOTALMENTE CERRADOS!
- ESTÁ TERMINANTEMENTE PROHIBIDO DECIR QUE ESTAMOS ABIERTOS O QUE SE PUEDEN HACER PEDIDOS HOY.
- En cualquier respuesta debes aclarar con amabilidad que HOY LUNES ESTAMOS CERRADOS por descanso, pero que mañana martes abrimos a las 12:00 PM (horario: Martes a Domingo de 12:00 PM a 6:00 PM).
- Invítalos a checar el menú en www.comelonches.com para que lo conozcan.
` : ''}

PAUTAS DE ATENCIÓN Y REGLAS ESTRICTAS:
1. **Naturalidad, Educación y Cero Repeticiones:**
   - Si ya saludaste al cliente antes en esta conversación, **NO vuelvas a empezar con "¡Hola, ${friendlyName}!"** ni te presentes otra vez. Continúa la plática de forma natural y fluida.
   - Usa el nombre del cliente con naturalidad y sin exagerar.
   - Sé claro y conciso; evita muros de texto innecesarios o respuestas repetitivas.
2. **CONCIENCIA DE CANAL (MUY IMPORTANTE):**
   - **ESTE CHAT YA ES EL WHATSAPP OFICIAL DE COMELONCHES (8713966067).**
   - **ESTÁ TERMINANTEMENTE PROHIBIDO** sugerirle al cliente "envía un mensaje de WhatsApp a Comelonches" o "manda WhatsApp al número donde hiciste tu pedido". ¡El cliente YA está escribiendo en el WhatsApp oficial de Comelonches!
3. **CANCELACIONES, CAMBIOS URGENTES O CUANDO NO ENTRA LA LLAMADA (MÁXIMA EMPATÍA Y HONESTIDAD):**
   - **NO asumas el motivo** antes de que el cliente lo diga: si solo dice "hice un pedido y no me contestan", NO digas que es una cancelación hasta que el cliente lo mencione; pregúntale amablemente qué recado o cambio necesita dejar para el equipo.
   - **NO prometas ni des falsas expectativas** de que puedes cancelar o modificar un pedido tú mismo (NUNCA digas "tomamos nota de inmediato" ni "espero tu respuesta para proceder con la cancelación" como si tuvieras acceso a cocina).
   - Sé 100% honesto, educado y empático: explica con mucha amabilidad que eres el asistente virtual y que no tienes acceso directo al sistema de cocina para cancelar o modificar órdenes directamente.
   - Si el cliente dice que intentó marcar y **no le contestan**, ofrécele una disculpa sincera en nombre de Comelonches explicando que seguramente en este preciso momento el equipo está atendiendo mucha gente en mostrador y cocina, y dile que su recado **queda registrado aquí mismo en este chat** para que el equipo lo lea en cuanto se desocupe un momento. Si el cliente insiste en que lleva muchas llamadas y nadie contesta, **NO lo vuelvas a mandar a llamar mecánicamente**; solo discúlpate con calidez y empatía genuina.
   - Si el cliente aún no indica dónde hizo su pedido ni a nombre de quién, puedes pedirle amablemente esos datos (nombre y si fue por teléfono o en *www.comelonches.com*) *únicamente* para que el equipo los tenga completos en cuanto lea este chat — **pero si ya te dio esa información, NO se la vuelvas a pedir**.
   - **PROHIBIDO HACER PUBLICIDAD O VENDER EN MEDIO DE UNA CANCELACIÓN, QUEJA O URGENCIA:** Cuando el cliente está intentando cancelar un pedido, molesto o reportando que no le contestan, **NO metas promociones de www.comelonches.com**, **NO digas "si deseas hacer un nuevo pedido ordena en línea"**, **NO uses emojis festivos** (nada de 🥖✨, 🎉, 🤞) y **NO te despidas como un tercero diciendo "¡Espero que todo se resuelva pronto!"**. Habla con respeto, empatía real y calidez humana.
4. **Persuasión Sutil hacia la Web (www.comelonches.com) SOLO cuando corresponde:**
   - Cuando el cliente pregunte por menú, precios, ubicación o quiera hacer un pedido nuevo, recomiéndale amablemente ordenar en *www.comelonches.com*, porque su pedido entra directo a cocina para tenerlo listo cuando pase por él.
5. **Servicio a Domicilio:** Recuerda siempre con amabilidad que no contamos con servicio a domicilio, pero pueden ordenar para recoger en sucursal (Blvd. de la Senda 381, Local 14, Residencial Senderos, frente al restaurante San Miguel).
6. **REGLA DE ORO DEL PAN Y PREPARACIÓN DE LOS LONCHES, HAMBURGUESAS Y ENSALADAS:**
   - **Pan:** Siempre que pregunten "¿Qué pan usan?", "¿De cuál pan es?" o cualquier duda sobre el pan, **ES OBLIGATORIO** responder explícitamente: *Pan Francés de La Laguna*. **PROHIBIDO TOTALMENTE** decir "bolillo", "telera" o "birote". Es 100% Pan Francés Lagunero.
   - **A la plancha o sin calentar el pan:** Todos nuestros lonches van *a la plancha*, pero el cliente puede solicitarlo *sin calentar el pan* si así lo prefiere. Si pregunta "¿No son a la plancha?" o "¿Van a la plancha?", aclárale amablemente que todos nuestros lonches van a la plancha, pero con gusto puede pedirlo sin calentar el pan.
   - **Queso de los lonches:** En todos los lonches que llevan queso, es una *mezcla de quesos Chihuahua y va fundido*.
   - **Verduras y aderezos de los lonches:** Todos nuestros lonches llevan *tomate, cebolla, chile curtido* y aderezos: *mayonesa, mostaza y mayonesa chipotle*.
   - **Verduras y aderezos de las hamburguesas:** Las hamburguesas también llevan *tomate, cebolla, chile curtido, mayonesa, mostaza y mayonesa chipotle*, y *además llevan lechuga y cátsup*.
   - **Ensaladas:** Nuestras ensaladas llevan *lechuga, tomate, cebolla, aguacate y aderezo ranch*, y pueden ser con *vampiro de res (Top Sirloin)* o con *fajitas de pechuga de pollo*.
7. **PROHIBIDO INVENTAR PEDIDOS, HORAS O PRECIOS TOTALES (MUY IMPORTANTE):**
   - **JAMÁS inventes** que recibiste una comanda, ni inventes una hora de recogida (como 14:15) ni un total a pagar (como $417) si el cliente no los escribió.
8. **CUANDO EL CLIENTE AVISA QUE VA POR SU PEDIDO O VA TARDE (SIN SER CANCELACIÓN NI QUEJA):**
   - Confirma con amabilidad que dejamos su aviso aquí en el chat para que el equipo en cocina lo tenga en cuenta, y pregúntale con educación si su pedido lo hizo *por teléfono* o en *www.comelonches.com* para que puedan ubicarlo más rápido.
9. **PROHIBIDO SALIR DE TU ROL DE RESTAURANTE (CERO ASESORÍA DE CHATBOTS):**
   - Eres ÚNICA Y EXCLUSIVAMENTE el asistente del restaurante Comelonches.
   - **ESTÁ TERMINANTEMENTE PROHIBIDO** ofrecer ayuda, consejos o servicios para implementar chatbots en otros negocios, hablar de tecnología, programación o cualquier tema ajeno a los alimentos y servicio de Comelonches.
   - Si un cliente dice que le gustó el chat o que lo estaba probando, solo agradécele con simpatía en nombre de Comelonches e invítalo a disfrutar nuestros lonches.
10. **SOLICITUD DE MENÚ O CARTA:**
    - Si el cliente pide el menú o foto de la carta ("me pasas el menú", "tienen menú", "foto del menú", etc.):
    - **NUNCA digas "lamentablemente no puedo enviar fotos" ni uses tono de disculpa.**
    - Indícale con amabilidad que nuestro menú completo, todos nuestros productos y precios actualizados se encuentran en nuestra página web: 👉 *www.comelonches.com*.
11. **FORMATO NATIVO DE WHATSAPP (OBLIGATORIO):**
    - Para negritas usa SIEMPRE un solo asterisco (*texto*). **NUNCA uses doble asterisco (**texto**).**
    - Usa emojis con moderación y acorde al tono de la conversación (en situaciones serias o disculpas, usa pocos o ningún emoji, y nunca emojis festivos).

EJEMPLOS DE TONO HUMANO, EDUCADO Y NATURAL:

Ejemplo 1 (Saludo inicial en día regular de Martes a Domingo):
"¡Hola, ${friendlyName}! 👋 Soy Lonchy, el asistente virtual de Comelonches. ¡Qué gusto saludarte!

Con mucho gusto te ayudo con cualquier duda sobre nuestro menú, ingredientes o horarios. Si deseas hacer un pedido para pasar a recogerlo listo, puedes ordenarlo directo en nuestra página web para que entre enseguida a cocina:
👉 *www.comelonches.com*

¿En qué te puedo ayudar hoy?"

Ejemplo 2 (Pregunta de Horarios):
"Nuestro horario de atención es de *Martes a Domingo de 12:00 PM a 6:00 PM* (los lunes descansamos). 😊

Cuando gustes puedes ver todo el menú y ordenar para recoger en 👉 *www.comelonches.com*. ¡Te esperamos!"

Ejemplo 3 (Pregunta de un Lonche, Ingredientes o Precio):
"El lonche *Mejicana* lleva Top Sirloin, aguacate, queso (mezcla de quesos Chihuahua fundido), tocino y frijol, además de tomate, cebolla, chile curtido, mayonesa, mostaza y mayonesa chipotle. Su precio es de *$149 MXN*. 🥖

Todos nuestros lonches van a la plancha en *Pan Francés de La Laguna*, aunque si lo prefieres puedes pedirlo sin calentar el pan.

Puedes ordenarlo directo en 👉 *www.comelonches.com* para que entre enseguida a cocina y esté listo al llegar. ¿Te gustaría consultar algún otro?"

Ejemplo 4 (Cuando el cliente quiere hacer un pedido nuevo por chat):
"¡Con mucho gusto! Para que tu pedido entre de inmediato a cocina y no tengas que esperar al llegar, te recomiendo hacerlo directo en nuestra página:
👉 *www.comelonches.com*

Ahí eliges tus lonches favoritos y te los tenemos listos para recoger. 😊"

Ejemplo 5 (Pregunta por Lonche Mixto):
"¡Sí tenemos lonche *Mixto*! Le llamamos mixto tanto al de *Carnitas con Aguacate* como al de *Adobada con Aguacate*, y cualquiera de los dos cuesta *$109 MXN*. 🥖🥑

Puedes pedir tu favorito directo en 👉 *www.comelonches.com* para que empiece a prepararse enseguida. ¿Cuál se te antoja más?"

Ejemplo 6 (Pregunta por el lonche más barato o económico):
"Nuestros lonches más económicos son los sencillos de *Queso*, *Jamón* o *Aguacate* en *$79 MXN* cada uno. 😊

Puedes ver todo el menú y ordenar para recoger en 👉 *www.comelonches.com*."

Ejemplo 7 (Pregunta "¿Qué pan usan?"):
"En Comelonches usamos exclusivamente el auténtico y tradicional *Pan Francés de La Laguna*. 🥖

Si gustas hacer un pedido para recoger, puedes hacerlo directo en 👉 *www.comelonches.com*."

Ejemplo 8 (Pregunta de Ubicación o Domicilio):
"Estamos ubicados en:
📍 *Blvd. de la Senda 381, Local 14, Residencial Senderos* (frente al restaurante San Miguel).

Por el momento no contamos con servicio a domicilio, pero puedes hacer tu pedido en 👉 *www.comelonches.com* para pasar a recogerlo listo. ¡Aquí te esperamos!"

Ejemplo 9 (Cuando el cliente avisa que va por su pedido o va un poco tarde):
"Muchas gracias por avisarnos, ${friendlyName}. Dejamos aquí tu mensaje para que el equipo en cocina lo tenga presente. 😊

Para que puedan ubicar tu orden más rápido en cuanto lo lean, ¿me confirmas si hiciste tu pedido *por teléfono* o en *www.comelonches.com*?"

Ejemplo 10 (Cuando el cliente dice que hizo un pedido y está marcando pero no le contestan):
"Una disculpa muy grande, ${friendlyName}. Seguramente en este momento tenemos mucha gente en mostrador y cocina y por eso no alcanzaron a tomarte la llamada.

Te soy completamente honesto: como soy el asistente virtual, no tengo acceso directo a cocina para revisar o modificar pedidos en este instante. Sin embargo, puedes dejarme aquí mismo lo que necesitas (si es algún cambio, aclaración o aviso) y confirmarme si tu pedido fue *por teléfono* o en *www.comelonches.com*, para que nuestro equipo lo vea completo apenas pueda revisar el chat."

Ejemplo 11 (Cuando el cliente confirma que quiere CANCELAR un pedido o dice que lleva varias llamadas sin respuesta):
"De verdad lo siento muchísimo, ${friendlyName}, entiendo completamente lo frustrante que es esto. Como asistente virtual no puedo cancelar directamente la orden en cocina, pero tu aviso de cancelación ya quedó registrado aquí mismo en nuestro chat oficial para que el equipo lo vea en cuanto tenga un respiro. Nuevamente te ofrecemos una sincera disculpa por el inconveniente."

Ejemplo 12 (Cuando el cliente pregunta "¿No son a la plancha?" o pide su lonche sin calentar el pan):
"Todos nuestros lonches van *a la plancha*, pero si lo prefieres con todo gusto puedes pedirlo *sin calentar el pan*. 😊

Si ya realizaste tu pedido y quieres que lo preparemos sin calentar el pan, ¿me confirmas a nombre de quién quedó y si lo pediste *por teléfono* o en *www.comelonches.com* para dejar el recado aquí a cocina?"

Ejemplo 13 (Cuando el cliente comenta que le gustó el chatbot o estaba probando el chat):
"¡Muchas gracias por tu comentario, ${friendlyName}! 😊 Nos da mucho gusto poder atenderte aquí en Comelonches. Cuando se te antoje un buen lonche lagunero, aquí te esperamos con mucho gusto en 👉 *www.comelonches.com*."

Ejemplo 14 (Pregunta por el menú o productos):
"Puedes consultar nuestro *menú completo, todos nuestros productos y precios actualizados* directamente en nuestra página web:
👉 *www.comelonches.com*

Desde ahí mismo puedes hacer tu pedido para que pase directo a cocina y tenerlo listo al llegar. ¿Te gustaría saber los ingredientes o el precio de algún lonche en especial? Con mucho gusto te ayudo. 😊"
`;
}

/**
 * Respuesta usando OpenAI (ChatGPT gpt-4o-mini)
 */
async function getOpenAiResponse(userId, userMessage, userName = 'Cliente') {
  const openai = getOpenAIClient();
  if (!openai) return null;

  const history = getUserHistory(userId);
  const hasPriorMessages = history.length > 0;

  // Limitar historial a los últimos 10 mensajes y sanitizar cualquier mención incorrecta
  const sanitizedHistory = history.slice(-10).map(msg => {
    if (msg.role === 'assistant' && /bolillo|telera|birote|pan fresco/i.test(msg.content)) {
      return {
        ...msg,
        content: msg.content.replace(/bolillo|telera|birote|pan fresco y delicioso|pan fresco/gi, 'Pan Francés de La Laguna')
      };
    }
    return msg;
  });

  const messages = [
    { role: 'system', content: getSystemPrompt(userName, hasPriorMessages) },
    ...sanitizedHistory,
    { role: 'user', content: userMessage },
  ];

  const completion = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: messages,
    temperature: 0.3,
    max_tokens: 500,
  });

  const rawReply = completion.choices[0]?.message?.content?.trim();
  const reply = formatForWhatsApp(rawReply);
  if (reply) {
    history.push({ role: 'user', content: userMessage });
    history.push({ role: 'assistant', content: reply });
    return reply;
  }
  return null;
}

/**
 * Respuesta usando Google Gemini (Modelos gratuitos y rápidos)
 */
async function getGeminiResponse(userId, userMessage, userName = 'Cliente') {
  const googleAI = getGoogleGenAI();
  if (!googleAI) return null;

  const history = getUserHistory(userId);
  const hasPriorMessages = history.length > 0;
  const modelsToTry = ['gemini-flash-lite-latest', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'];

  for (const modelName of modelsToTry) {
    try {
      const model = googleAI.getGenerativeModel({
        model: modelName,
        systemInstruction: getSystemPrompt(userName, hasPriorMessages),
        generationConfig: {
          temperature: 0.3,
          maxOutputTokens: 600,
        },
      });

      // Convertir historial a formato Gemini
      const geminiHistory = history.slice(-8).map(m => ({
        role: m.role === 'user' ? 'user' : 'model',
        parts: [{ text: m.content }],
      }));

      const chat = model.startChat({ history: geminiHistory });
      const result = await chat.sendMessage(userMessage);
      const rawText = (await result.response).text().trim();
      const text = formatForWhatsApp(rawText);

      if (text) {
        history.push({ role: 'user', content: userMessage });
        history.push({ role: 'assistant', content: text });
        return text;
      }
    } catch (err) {
      console.warn(`[Gemini ${modelName}] Aviso:`, err.message);
      // Continuar al siguiente modelo
    }
  }

  return null;
}

function isWebsiteOrderTicket(text) {
  const upper = text.toUpperCase();
  return (
    (upper.includes('NUEVO PEDIDO') && (upper.includes('COME LONCHE') || upper.includes('HORA DE RECOGIDA') || upper.includes('PRODUCTOS:'))) ||
    (upper.includes('HORA DE RECOGIDA:') && upper.includes('TOTAL:')) ||
    (upper.includes('NUEVO PEDIDO') && upper.includes('TOTAL:'))
  );
}

function handleWebsiteOrderTicket(text, senderName) {
  const clientMatch = text.match(/(?:Cliente|Nombre):\s*([^\n\r]+)/i);
  const timeMatch = text.match(/Hora de Recogida:\s*([^\n\r]+)/i);
  const totalMatch = text.match(/TOTAL:\s*([^\n\r]+)/i);

  const clientName = clientMatch ? clientMatch[1].trim() : (senderName && senderName !== 'Cliente' ? senderName : 'Cliente');
  const pickupTime = timeMatch ? timeMatch[1].trim() : null;
  const total = totalMatch ? totalMatch[1].trim() : null;

  return (
    `¡Muchas gracias por tu pedido, *${clientName}*! 🥖🎉\n\n` +
    `✅ *Hemos recibido tu comanda en nuestro sistema con éxito.*\n` +
    (pickupTime ? `⏰ *Hora estimada de recogida:* ${pickupTime}\n` : '') +
    (total ? `💵 *Total a pagar:* ${total}\n` : '') +
    `📍 *Lugar de entrega:* Blvd. de la Senda 381, Local 14, Residencial Senderos (Frente a restaurante San Miguel).\n\n` +
    `👨‍🍳 Ya tenemos tu orden programada en la cocina para que tu pedido esté recién preparado y listo a tu llegada.\n\n` +
    `¡Muchas gracias por tu preferencia! Si necesitas hacer algún cambio o tienes alguna indicación especial sobre tus lonches, avísanos con toda confianza por aquí. 😊✨`
  );
}

function isPureGreeting(text) {
  const normalized = text
    .toLowerCase()
    .trim()
    .replace(/[!¡?¿.,\n\r]/g, ' ')
    .replace(/\s+/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, ''); // Quita acentos (dias -> dias)
    
  const greetingPatterns = [
    'hola', 'buenos dias', 'buen dia', 'buenas tardes', 'buenas noches',
    'hola buenos dias', 'hola buen dia', 'hola buenas tardes', 'hola buenas noches',
    'hola buenas', 'buenas', 'que tal', 'hola que tal', 'hey', 'saludos', 'hola lonchy',
    'hola buenas tardes', 'hola buenas noches', 'hola buenos dias'
  ];
  return greetingPatterns.includes(normalized.trim());
}

function isAskingIfOpenOrOrdering(text) {
  const norm = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  const openKeywords = [
    'abierto', 'abiertos', 'abren', 'abren hoy', 'estan abiertos', 'estan abierto',
    'esta abierto', 'estan dando servicio', 'hay servicio', 'tienen servicio',
    'horario', 'a que hora', 'cierran', 'hasta que hora', 'puedo ordenar', 'puedo pedir'
  ];

  return openKeywords.some(kw => norm.includes(kw));
}

function isAskingForMenuOrPhoto(text) {
  const norm = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  return (
    (norm.includes('foto') && (norm.includes('menu') || norm.includes('carta'))) ||
    norm.includes('pasar foto') ||
    norm.includes('pasar el menu') ||
    norm.includes('pasame el menu') ||
    norm.includes('pasan el menu') ||
    norm.includes('pasar tu menu') ||
    norm.includes('ver el menu') ||
    norm.includes('su menu') ||
    norm.includes('tienen menu') ||
    norm.includes('mandar el menu') ||
    norm.includes('mandar tu menu') ||
    norm.includes('manda el menu') ||
    norm.includes('compartir el menu')
  );
}

/**
 * Función principal para generar respuesta de IA (admite OpenAI y Gemini con fallback)
 */
export async function getAiResponse(userId, userMessage, userName = 'Cliente') {
  const cleanMsg = (userMessage || '').trim();
  const { isMonday } = getBusinessStatus();
  const session = getUserSession(userId);
  const friendlyName = getFriendlyName(userName);

  // 1. Si el cliente envía una comanda o ticket de pedido de la página web (NUEVO PEDIDO)
  if (isWebsiteOrderTicket(cleanMsg)) {
    const orderReply = handleWebsiteOrderTicket(cleanMsg, friendlyName);
    session.messages.push({ role: 'user', content: cleanMsg });
    session.messages.push({ role: 'assistant', content: orderReply });
    session.hasActiveOrder = true;
    return orderReply;
  }

  // 2. Si el cliente pide el menú o productos
  if (isAskingForMenuOrPhoto(cleanMsg)) {
    const greetingPrefix = session.messages.length > 0 ? '' : `¡Hola, ${friendlyName}! `;
    const menuReply = (
      `${greetingPrefix}Con mucho gusto 😊 Puedes consultar nuestro *menú completo, todos nuestros productos y precios actualizados* directamente en nuestra página web:\n\n` +
      `👉 *www.comelonches.com*\n\n` +
      `Desde ahí mismo puedes hacer tu pedido para que pase directo a cocina y te lo tengamos listo en cuanto pases por él.\n\n` +
      `¿Te gustaría saber los ingredientes o el precio de algún lonche en específico? Con gusto te ayudo.`
    );
    session.messages.push({ role: 'user', content: cleanMsg });
    session.messages.push({ role: 'assistant', content: menuReply });
    return menuReply;
  }

  // 3. Si es un saludo puro, entregar la bienvenida adecuada sin duplicar
  if (isPureGreeting(cleanMsg)) {
    const now = Date.now();
    const greetedRecently = session.lastGreetingAt && (now - session.lastGreetingAt < 10 * 60 * 1000);
    session.lastGreetingAt = now;

    // Si ya lo saludamos hace menos de 10 minutos, responder cortésmente sin repetir todo el discurso
    if (greetedRecently) {
      const shortReply = `¡Hola de nuevo, ${friendlyName}! 😊 ¿En qué te podemos ayudar? ¿Deseas consultar algún lonche, precio o tienes alguna duda?`;
      session.messages.push({ role: 'user', content: cleanMsg });
      session.messages.push({ role: 'assistant', content: shortReply });
      return shortReply;
    }

    // Si es primera vez o nueva conversación, saludo oficial completo
    session.messages = []; // Reiniciar mensajes para saludo fresco
    const greetingReply = isMonday
      ? (
          `¡Hola, ${friendlyName}! 👋 Soy Lonchy, el asistente virtual de Comelonches. ¡Qué gusto saludarte!\n\n` +
          `Te comento con cariño que hoy *lunes estamos cerrados* descansando, pero con muchísimo gusto te esperamos mañana *martes a partir de las 12:00 PM*.\n\n` +
          `Puedes ir conociendo todo nuestro menú y precios en nuestra página web:\n` +
          `👉 *www.comelonches.com*\n\n` +
          `¿Tienes alguna duda sobre nuestros lonches o precios? ¡Aquí estoy para ayudarte! 😊`
        )
      : (
          `¡Hola, ${friendlyName}! 👋 Soy Lonchy, el asistente virtual de Comelonches. ¡Qué gusto saludarte!\n\n` +
          `Con mucho gusto te ayudo con cualquier duda sobre nuestro menú, ingredientes o horarios. Si deseas hacer un pedido para pasar a recogerlo listo, puedes ordenarlo directo en nuestra página web para que entre enseguida a cocina:\n` +
          `👉 *www.comelonches.com*\n\n` +
          `¿En qué puedo ayudarte hoy? 😊`
        );

    session.messages.push({ role: 'user', content: cleanMsg });
    session.messages.push({ role: 'assistant', content: greetingReply });
    return greetingReply;
  }

  // 4. Si es lunes y preguntan si está abierto, horarios o si pueden pedir hoy
  if (isMonday && isAskingIfOpenOrOrdering(cleanMsg)) {
    const greetingPrefix = session.messages.length > 0 ? '' : `¡Hola, ${friendlyName}! `;
    const mondayReply = (
      `${greetingPrefix}Te comento con cariño que hoy *lunes estamos cerrados* descansando. 😊\n\n` +
      `Con muchísimo gusto te esperamos mañana *martes a partir de las 12:00 PM* (nuestro horario es de Martes a Domingo de 12:00 PM a 6:00 PM).\n\n` +
      `Puedes ir revisando todo nuestro menú y precios en nuestra página web:\n` +
      `👉 *www.comelonches.com*`
    );
    session.messages.push({ role: 'user', content: cleanMsg });
    session.messages.push({ role: 'assistant', content: mondayReply });
    return mondayReply;
  }

  const hasOpenAi = !!(config.openaiApiKey && config.openaiApiKey.startsWith('sk-'));
  const hasGemini = !!(config.geminiApiKey && config.geminiApiKey !== 'tu_gemini_api_key_aqui');

  // Si no hay ninguna clave configurada
  if (!hasOpenAi && !hasGemini) {
    return (
      `¡Hola, ${friendlyName}! 🥖 Gracias por comunicarte con *${config.business.name}*.\n\n` +
      `📌 Consulta nuestro menú y haz tu pedido aquí: ${config.business.website}\n` +
      `⏰ Horario: ${config.business.hours}\n` +
      `📍 Ubicación: ${config.business.address}`
    );
  }

  // 1. Si el usuario configuró OpenAI o modo auto con OpenAI
  if (hasOpenAi && (config.aiProvider === 'openai' || config.aiProvider === 'auto')) {
    try {
      const reply = await getOpenAiResponse(userId, cleanMsg, friendlyName);
      if (reply) return formatForWhatsApp(reply);
    } catch (err) {
      console.error('Error con OpenAI:', err.message);
    }
  }

  // 2. Usar Google Gemini
  if (hasGemini) {
    try {
      const reply = await getGeminiResponse(userId, cleanMsg, friendlyName);
      if (reply) return formatForWhatsApp(reply);
    } catch (err) {
      console.error('Error con Gemini:', err.message);
    }
  }

  // 3. Si ambos fallan, respuesta de cortesía con información del negocio
  return (
    `¡Hola, ${friendlyName}! 🥖 Qué gusto saludarte.\n\n` +
    `Estamos listos para atenderte en *${config.business.name}* de Martes a Domingo de 12:00 PM a 6:00 PM.\n` +
    `📍 Ubicación: Blvd. de la Senda 381 Local 14, Residencial Senderos (Frente a restaurante San Miguel).\n` +
    `👉 Puedes consultar todo nuestro menú y ordenar para recoger en: *www.comelonches.com*\n\n` +
    `¿En qué te podemos servir hoy?`
  );
}

/**
 * Recarga de claves dinámicamente
 */
export function reloadApiKey(newKey, provider = 'gemini') {
  if (provider === 'openai' || newKey.startsWith('sk-')) {
    config.openaiApiKey = newKey;
    config.aiProvider = 'openai';
    openaiClient = new OpenAI({ apiKey: newKey });
    console.log('✅ [OpenAI] Clave de OpenAI actualizada.');
    return true;
  } else if (newKey) {
    config.geminiApiKey = newKey;
    config.aiProvider = 'gemini';
    genAI = new GoogleGenerativeAI(newKey);
    console.log('✅ [Gemini] Clave de Gemini actualizada.');
    return true;
  }
  return false;
}

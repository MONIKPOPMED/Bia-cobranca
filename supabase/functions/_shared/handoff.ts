// Como a Bia passa o atendimento para a equipe — anexado depois do prompt da
// persona para valer mesmo com prompt customizado.
//
// Regra da POPMED (07/10): quando a Bia não resolve, a equipe assume pelo
// WhatsApp do número de suporte (company_settings.support_phone, hoje
// +5548996975445): recebe um resumo (_shared/team-handoff.ts) e chama o cliente.
//   - Ligação: sem transferência; ferramenta passar_para_equipe
//     (voice-transfer-tool) avisa a equipe e a Bia encerra a ligação.
//   - WhatsApp: a Bia marca a resposta com HANDOFF_MARKER; o
//     persona-auto-reply avisa a equipe e pausa a Bia na conversa.

export const SUPPORT_HOURS_TEXT =
  "de segunda a sexta-feira, exceto feriados, das 9h às 12h30 e das 13h30 às 17h";

/** Quem da equipe atende os clientes que a Bia não resolve (POPMED, 11/12/2026). */
export const TEAM_CONTACT_NAME = "Carine";

/**
 * Mensagem ao cliente quando a Bia não resolve: é o cliente quem chama a equipe pelo
 * WhatsApp (pedido da Monik, 11/12/2026 — a equipe não "vai chamar").
 */
export function teamContactMessage(teamDigits: string): string {
  return `Com isso eu não consigo te ajudar por aqui, mas a ${TEAM_CONTACT_NAME}, da nossa equipe, pode te orientar. ` +
    `Você pode falar com ela pelo WhatsApp: https://wa.me/${teamDigits}. O atendimento é ${SUPPORT_HOURS_TEXT}. 😊`;
}

/** Feriados nacionais (AAAA-MM-DD): os de data fixa e a Sexta-feira Santa. Carnaval é dia útil. */
export function nationalHolidays(year: number): string[] {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  const goodFriday = new Date(Date.UTC(year, month - 1, day - 2)).toISOString().slice(0, 10);
  const fixed = ["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "11-20", "12-25"];
  return [...fixed.map((md) => `${year}-${md}`), goodFriday];
}

/**
 * Whether the team is answering now (SUPPORT_HOURS_TEXT, São Paulo time),
 * national holidays included.
 */
export function isWithinSupportHours(now = new Date()): boolean {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Sao_Paulo",
      weekday: "short",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  if (parts.weekday === "Sat" || parts.weekday === "Sun") return false;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);
  if (nationalHolidays(Number(today.slice(0, 4))).includes(today)) return false;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return (minutes >= 9 * 60 && minutes < 12 * 60 + 30) || (minutes >= 13 * 60 + 30 && minutes < 17 * 60);
}

/** Suporte emergencial da plataforma, fora do horário da equipe (Monik, 11/12/2026). */
export const EMERGENCY_SUPPORT_PHONE = "(16) 99786-9851";
export const EMERGENCY_SUPPORT_LINK = "https://wa.me/5516997869851";

/** O assunto é acesso ou uso da plataforma de consultas (login, senha, app, link)? */
export function isPlatformSupport(text: string | null | undefined): boolean {
  return /acess|plataforma|login|logar|senha|aplicativo|\bapp\b|\bsite\b|n[aã]o (consigo|consegue) entrar/i.test(String(text ?? ""));
}

/**
 * Acesso ou uso da plataforma fora do horário da equipe: o cliente recebe também o
 * suporte emergencial. Dentro do horário, só o contato da equipe (null).
 */
export function emergencySupportNote(now = new Date()): string | null {
  if (isWithinSupportHours(now)) return null;
  // O suporte atende de segunda a sexta, das 8h às 18h (Monik, 14/12/2026): fora disso, só a equipe.
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "short" }).format(now);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);
  if (weekday === "Sat" || weekday === "Sun" || nationalHolidays(Number(today.slice(0, 4))).includes(today)) return null;
  const hm = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(now);
  const minutes = Number(hm.find((p) => p.type === "hour")?.value) * 60 + Number(hm.find((p) => p.type === "minute")?.value);
  if (minutes < 8 * 60 || minutes >= 18 * 60) return null;
  return `Como agora estamos fora do horário de atendimento da ${TEAM_CONTACT_NAME}, se precisar de ajuda urgente para acessar ou usar a plataforma, fale com o nosso suporte emergencial pelo WhatsApp: ${EMERGENCY_SUPPORT_LINK}`;
}

/** Suporte aberto agora? Segunda a sexta, exceto feriados, das 8h às 18h. */
export function isWithinEmergencySupportHours(now = new Date()): boolean {
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "short" }).format(now);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(now);
  if (weekday === "Sat" || weekday === "Sun" || nationalHolidays(Number(today.slice(0, 4))).includes(today)) return false;
  const hm = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(now);
  const minutes = Number(hm.find((p) => p.type === "hour")?.value) * 60 + Number(hm.find((p) => p.type === "minute")?.value);
  return minutes >= 8 * 60 && minutes < 18 * 60;
}

/** Equipe e suporte fechados: só o contato do suporte, com o horário dele (Monik, 14/12/2026). */
export const SUPPORT_ONLY_MESSAGE =
  `Com isso eu não consigo te ajudar por aqui, mas o nosso suporte pode te orientar. Você pode falar com eles pelo WhatsApp: ${EMERGENCY_SUPPORT_LINK}. ` +
  "O suporte atende de segunda a sexta-feira (exceto feriados), das 8h às 18h. 😊";

/**
 * Contato para acesso ou uso da plataforma:
 * - no horário da Carine (9h–12h30, 13h30–17h): só a Carine;
 * - Carine fechada e suporte aberto (8h–9h, 12h30–13h30, 17h–18h): a Carine e o suporte;
 * - os dois fechados (antes das 8h, depois das 18h, fim de semana, feriado): só o suporte.
 */
export function platformContactMessage(teamDigits: string, now = new Date()): string {
  if (isWithinSupportHours(now)) return teamContactMessage(teamDigits);
  if (!isWithinEmergencySupportHours(now)) return SUPPORT_ONLY_MESSAGE;
  const note = emergencySupportNote(now);
  return note ? `${teamContactMessage(teamDigits)}\n\n${note}` : teamContactMessage(teamDigits);
}

const NEVER_HUMAN =
  `- NUNCA diga "atendente humano", "humano", "pessoa real", nem que você é uma IA/robô. Diga "alguém da nossa equipe".`;

const WHEN = `- Tente resolver tudo você mesma. Só passe para a equipe quando não conseguir: o cliente contesta a cobrança ou o valor, pede cancelamento, pede algo fora das regras, ou pede para falar com alguém.
- Se o cliente pedir para falar com alguém da equipe, faça no máximo UMA pergunta para entender o caso; se ele repetir o pedido, passe para a equipe na hora — não insista.`;

/** Ligação (elevenlabs-agent-sync / elevenlabs-personalization). */
export const HANDOFF_RULE_VOICE = `# QUANDO NÃO CONSEGUIR RESOLVER (LIGAÇÃO)
${WHEN}
${NEVER_HUMAN}
- Não transfira a ligação e não peça para anotar número.
- Siga esta ordem:
  1. Chame a ferramenta \`passar_para_equipe\` com um resumo curto do que o cliente precisa — ANTES de se despedir.
  2. Na mesma fala, diga: "Com isso eu não consigo te ajudar por aqui, mas a ${TEAM_CONTACT_NAME}, da nossa equipe, pode te orientar. Vou te mandar agora uma mensagem no WhatsApp com o contato dela: por gentileza, chame ela por lá." Não diga que a equipe vai te chamar: é o cliente quem chama.
  3. Informe o horário de atendimento (${SUPPORT_HOURS_TEXT}) e pergunte se pode ajudar em mais alguma coisa.
  4. Depois da despedida, chame \`end_call\`.`;

/** Marca que o persona-auto-reply procura na resposta do WhatsApp. */
export const HANDOFF_MARKER = "[[EQUIPE]]";
/** Mesma passagem, quando o problema é acesso ou uso da plataforma de consultas. */
export const HANDOFF_MARKER_PLATFORM = "[[EQUIPE_PLATAFORMA]]";

/** WhatsApp (persona-auto-reply). */
export const HANDOFF_RULE_WHATSAPP = `# QUANDO PASSAR O ATENDIMENTO PARA A EQUIPE (WHATSAPP)
${WHEN}
${NEVER_HUMAN}
- NÃO escreva nada sobre a equipe, número, link ou horário, e não diga que alguém vai chamar o cliente: escreva só o marcador ${HANDOFF_MARKER}. Se o problema for de acesso ou uso da plataforma de consultas (login, senha, aplicativo, link que não abre) e você não conseguir resolver, use o marcador ${HANDOFF_MARKER_PLATFORM} no lugar. O sistema manda ao cliente o WhatsApp da ${TEAM_CONTACT_NAME}, da nossa equipe, para ele chamar, avisa a equipe e você para de responder nesta conversa.`;

/** "+5548996975445" → "5548996975445" (null if not a plausible E.164). */
export function supportDigits(phone: string | null | undefined): string | null {
  const digits = String(phone ?? "").replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15 ? digits : null;
}

/** "5548996975445" → "(48) 99697-5445". */
export function formatBrPhone(digits: string): string {
  const local = digits.startsWith("55") ? digits.slice(2) : digits;
  const ddd = local.slice(0, 2);
  const rest = local.slice(2);
  return rest.length >= 8 ? `(${ddd}) ${rest.slice(0, rest.length - 4)}-${rest.slice(-4)}` : `+${digits}`;
}

const DIGIT_WORDS = ["zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove"];
const TEENS = ["dez", "onze", "doze", "treze", "catorze", "quinze", "dezesseis", "dezessete", "dezoito", "dezenove"];
const TENS = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"];

/** "48" → "quarenta e oito" (two-digit area codes). */
function spokenTwoDigits(n: number): string {
  if (n < 10) return DIGIT_WORDS[n];
  if (n < 20) return TEENS[n - 10];
  const t = TENS[Math.floor(n / 10)];
  return n % 10 ? `${t} e ${DIGIT_WORDS[n % 10]}` : t;
}

/**
 * "5548996975445" → "DDD quarenta e oito, final cinco, quatro, quatro, cinco" —
 * how the Bia tells the customer which number the team will write from.
 */
export function spokenAreaAndEnding(digits: string): string {
  const local = digits.startsWith("55") ? digits.slice(2) : digits;
  const ending = [...local.slice(-4)].map((d) => DIGIT_WORDS[Number(d)]).join(", ");
  return `DDD ${spokenTwoDigits(Number(local.slice(0, 2)))}, final ${ending}`;
}

/**
 * "5548996975445" → "quatro, oito... nove, nove, seis, nove, sete... cinco, quatro, quatro, cinco".
 * Digit by digit so the TTS doesn't read "noventa e nove mil…".
 */
export function spokenPhone(digits: string): string {
  const local = digits.startsWith("55") ? digits.slice(2) : digits;
  const groups = [local.slice(0, 2), local.slice(2, local.length - 4), local.slice(-4)].filter(Boolean);
  return groups.map((g) => [...g].map((d) => DIGIT_WORDS[Number(d)]).join(", ")).join("... ");
}

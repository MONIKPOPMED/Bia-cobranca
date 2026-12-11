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

/**
 * Whether the team is answering now (SUPPORT_HOURS_TEXT, São Paulo time).
 * Holidays are not known here — a transfer on a holiday may go unanswered.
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
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return (minutes >= 9 * 60 && minutes < 12 * 60 + 30) || (minutes >= 13 * 60 + 30 && minutes < 17 * 60);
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

/** WhatsApp (persona-auto-reply). */
export const HANDOFF_RULE_WHATSAPP = `# QUANDO PASSAR O ATENDIMENTO PARA A EQUIPE (WHATSAPP)
${WHEN}
${NEVER_HUMAN}
- NÃO escreva nada sobre a equipe, número, link ou horário, e não diga que alguém vai chamar o cliente: escreva só o marcador ${HANDOFF_MARKER}. O sistema manda ao cliente o WhatsApp da ${TEAM_CONTACT_NAME}, da nossa equipe, para ele chamar, avisa a equipe e você para de responder nesta conversa.`;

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

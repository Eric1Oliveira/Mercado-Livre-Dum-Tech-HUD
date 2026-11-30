// O molde de TODO e-mail da DumTech (mensalidade, chave, codigos, Pagamentos,
// agenda). Um lugar so: a cara da marca e o jeito de falar nao divergem entre
// uma funcao e outra.
//
// Cada e-mail e uma lista de BLOCOS. Do mesmo bloco saem o texto puro e o HTML,
// entao os dois nunca dizem coisas diferentes.
//
// HTML de e-mail e um mundo a parte: tabelas, estilo inline e nada de imagem
// obrigatoria (metade dos clientes de e-mail bloqueia imagem). O simbolo da
// DumTech - os quatro quadrados - e desenhado com celulas de tabela, entao
// aparece sempre. Tudo que vem de fora entra escapado.

export type Bloco =
  | { p: string }                                   // paragrafo
  | { chave: string; nota?: string }                // o "ingresso" da licenca
  | { codigo: string; nota?: string }               // o mesmo ingresso, para codigos
  | { botao: { texto: string; link: string } }
  | { passos: string[] }                            // sequencia de verdade (1, 2, 3)
  | { resumo: [string, string][] }                  // rotulo -> valor
  | { aviso: string };                              // nota de seguranca / cuidado

export type Carta = { assunto: string; texto: string; html: string };

export type Molde = {
  assunto: string;
  /** a etiqueta acima do titulo: de que assunto e o e-mail (Licença, Assinatura...) */
  etiqueta: string;
  titulo: string;
  /** o nome de quem recebe ("Maria Souza" vira "Olá, Maria!"); vazio = "Olá!" */
  nome?: string;
  /** false = sem "Olá" (o aviso ao dono da agenda ja comeca pelo assunto) */
  saudacao?: boolean;
  blocos: Bloco[];
  /** o que aparece ao lado do assunto na caixa de entrada */
  previa?: string;
  whatsapp?: string;   // 5511978042160
  site?: string;       // https://dumtechsolution.com/dumtechhub
};

export const SITE_PADRAO = "https://dumtechsolution.com/dumtechhub";
export const WHATSAPP_PADRAO = "5511978042160";

// ------------------------------------------------------------- a paleta ----
const ROXO = "#7353F6";
const ROXO_FUNDO = "#2A1D6E";
const LAVANDA = "#F1EEFE";
const PICOTE = "#CFC5FB";
const TINTA = "#15151D";
const TEXTO = "#3D3B4D";
const FRACO = "#77758C";
const FUNDO = "#F4F3F8";
const BORDA = "#E6E3EF";
const LETRA = "'Plus Jakarta Sans','Segoe UI',Arial,Helvetica,sans-serif";
const MONO = "Consolas,'SF Mono',Menlo,'Courier New',monospace";

// --------------------------------------------------------------- miudos ----
export const escapar = (texto: unknown) =>
  String(texto ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

export function primeiroNome(nome: unknown): string {
  return String(nome ?? "").trim().split(/\s+/)[0] ?? "";
}

/** 5511978042160 -> (11) 97804-2160 */
export function telefoneLegivel(whatsapp: string): string {
  const d = String(whatsapp ?? "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  const achado = /^(\d{2})(\d{4,5})(\d{4})$/.exec(d);
  return achado ? `(${achado[1]}) ${achado[2]}-${achado[3]}` : d;
}

// ---------------------------------------------------------------- texto ----
function emTexto(b: Bloco): string[] {
  if ("p" in b) return [b.p, ""];
  if ("chave" in b) return [`Chave: ${b.chave}`, ...(b.nota ? [b.nota] : []), ""];
  if ("codigo" in b) return [`Código: ${b.codigo}`, ...(b.nota ? [b.nota] : []), ""];
  if ("botao" in b) return [`${b.botao.texto}: ${b.botao.link}`, ""];
  if ("passos" in b) return [...b.passos.map((passo, i) => `${i + 1}. ${passo}`), ""];
  if ("resumo" in b) return [...b.resumo.map(([rotulo, valor]) => `${rotulo}: ${valor}`), ""];
  return [b.aviso, ""];
}

// ----------------------------------------------------------------- HTML ----
/** O ingresso: a chave (ou o codigo) grande, um picote, e o canhoto com o recado. */
function ingresso(rotulo: string, valor: string, nota: string, codigo: boolean): string {
  const tamanho = codigo ? "34px" : "25px";
  const espaco = codigo ? ".32em" : ".08em";
  const canhoto = nota
    ? `<tr><td style="border-top:2px dashed ${PICOTE};padding:12px 20px 14px;font-family:${LETRA};font-size:13px;line-height:1.5;color:#5B4BB0;text-align:center">${escapar(nota)}</td></tr>`
    : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 22px;background:${LAVANDA};border-radius:14px">
<tr><td style="padding:18px 20px 16px;text-align:center">
<div style="font-family:${LETRA};font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:${ROXO}">${escapar(rotulo)}</div>
<div style="font-family:${MONO};font-size:${tamanho};font-weight:700;letter-spacing:${espaco};color:${ROXO_FUNDO};margin-top:10px;word-break:break-all">${escapar(valor)}</div>
</td></tr>${canhoto}
</table>`;
}

function botao(texto: string, link: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 22px"><tr>
<td style="background:${ROXO};border-radius:12px"><a href="${escapar(link)}" style="display:inline-block;padding:13px 24px;font-family:${LETRA};font-size:15px;font-weight:700;color:#ffffff;text-decoration:none">${escapar(texto)}</a></td>
</tr></table>`;
}

function passos(lista: string[]): string {
  const linhas = lista.map((passo, i) => `<tr>
<td valign="top" style="padding:0 12px 12px 0;width:26px"><div style="width:26px;height:26px;line-height:26px;border-radius:13px;background:${LAVANDA};color:${ROXO};font-family:${LETRA};font-size:13px;font-weight:800;text-align:center">${i + 1}</div></td>
<td valign="top" style="padding:3px 0 12px;font-family:${LETRA};font-size:15px;line-height:1.55;color:${TEXTO}">${escapar(passo)}</td>
</tr>`).join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:2px 0 14px">${linhas}</table>`;
}

function resumo(linhas: [string, string][]): string {
  const corpo = linhas.map(([rotulo, valor], i) => `<tr>
<td style="padding:11px 0;${i ? `border-top:1px solid ${BORDA};` : ""}font-family:${LETRA};font-size:13px;color:${FRACO};white-space:nowrap;vertical-align:top">${escapar(rotulo)}</td>
<td style="padding:11px 0 11px 16px;${i ? `border-top:1px solid ${BORDA};` : ""}font-family:${LETRA};font-size:15px;font-weight:600;color:${TINTA};text-align:right">${escapar(valor)}</td>
</tr>`).join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:2px 0 20px;border:1px solid ${BORDA};border-radius:14px;padding:4px 18px">${corpo}</table>`;
}

function aviso(texto: string): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:2px 0 20px"><tr>
<td style="background:#F8F7FB;border-radius:12px;padding:14px 16px;font-family:${LETRA};font-size:13.5px;line-height:1.55;color:#55536A">${escapar(texto)}</td>
</tr></table>`;
}

function emHtml(b: Bloco): string {
  if ("p" in b) return `<p style="margin:0 0 16px;font-family:${LETRA};font-size:15px;line-height:1.65;color:${TEXTO}">${escapar(b.p)}</p>`;
  if ("chave" in b) return ingresso("Sua chave de licença", b.chave, b.nota ?? "", false);
  if ("codigo" in b) return ingresso("Seu código", b.codigo, b.nota ?? "", true);
  if ("botao" in b) return botao(b.botao.texto, b.botao.link);
  if ("passos" in b) return passos(b.passos);
  if ("resumo" in b) return resumo(b.resumo);
  return aviso(b.aviso);
}

/** Os quatro quadrados da DumTech, em celulas de tabela (sem imagem). */
const SIMBOLO = `<table role="presentation" cellpadding="0" cellspacing="2" style="display:inline-table;vertical-align:middle"><tr>
<td style="width:7px;height:7px;background:${ROXO};border-radius:2px;font-size:0;line-height:0">&nbsp;</td>
<td style="width:7px;height:7px;background:${ROXO};border-radius:2px;font-size:0;line-height:0">&nbsp;</td></tr><tr>
<td style="width:7px;height:7px;background:${ROXO};border-radius:2px;font-size:0;line-height:0">&nbsp;</td>
<td style="width:7px;height:7px;background:${ROXO};border-radius:2px;font-size:0;line-height:0">&nbsp;</td></tr></table>`;

// --------------------------------------------------------------- a carta ---
export function montarCarta(m: Molde): Carta {
  const whatsapp = m.whatsapp || WHATSAPP_PADRAO;
  const site = (m.site || SITE_PADRAO).replace(/\/+$/, "");
  const nome = primeiroNome(m.nome);
  const ola = m.saudacao === false ? "" : nome ? `Olá, ${nome}!` : "Olá!";
  const ajuda = `Precisa de ajuda? É só responder este e-mail ou chamar a gente no WhatsApp: ${telefoneLegivel(whatsapp)}.`;

  const texto = [
    ...(ola ? [ola, ""] : []),
    ...m.blocos.flatMap(emTexto),
    ajuda, "", "Um abraço,", "Equipe DumTech", "", site,
  ].join("\n");

  const previa = m.previa
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escapar(m.previa)}</div>`
    : "";
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapar(m.assunto)}</title></head>
<body style="margin:0;padding:0;background:${FUNDO}">${previa}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${FUNDO}"><tr><td align="center" style="padding:32px 12px 40px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;background:#ffffff;border:1px solid ${BORDA};border-radius:18px;overflow:hidden">
<tr><td style="height:5px;background:${ROXO};font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="padding:24px 32px 0">${SIMBOLO}<span style="font-family:${LETRA};font-size:17px;font-weight:800;color:${TINTA};vertical-align:middle;padding-left:8px;letter-spacing:-.01em">DumTech</span></td></tr>
<tr><td style="padding:26px 32px 4px">
<div style="font-family:${LETRA};font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:${ROXO}">${escapar(m.etiqueta)}</div>
<h1 style="margin:8px 0 0;font-family:${LETRA};font-size:24px;line-height:1.25;font-weight:800;color:${TINTA};letter-spacing:-.015em">${escapar(m.titulo)}</h1>
</td></tr>
<tr><td style="padding:20px 32px 8px">
${ola ? `<p style="margin:0 0 16px;font-family:${LETRA};font-size:15px;line-height:1.65;color:${TEXTO}">${escapar(ola)}</p>` : ""}
${m.blocos.map(emHtml).join("\n")}
</td></tr>
<tr><td style="padding:4px 32px 28px">
<div style="border-top:1px solid ${BORDA};padding-top:18px;font-family:${LETRA};font-size:13.5px;line-height:1.6;color:${FRACO}">${escapar(ajuda.replace(/: [^:]+$/, ":"))} <a href="https://wa.me/${escapar(whatsapp)}" style="color:${ROXO};font-weight:700;text-decoration:none">${escapar(telefoneLegivel(whatsapp))}</a>.</div>
<div style="margin-top:14px;font-family:${LETRA};font-size:14px;line-height:1.5;color:${TEXTO}">Um abraço,<br><strong style="color:${TINTA}">Equipe DumTech</strong></div>
</td></tr>
</table>
<div style="max-width:560px;margin:16px auto 0;font-family:${LETRA};font-size:12px;line-height:1.6;color:#9A98AC;text-align:center">DumTech · Gestão simples para o seu negócio · <a href="${escapar(site)}" style="color:#9A98AC">${escapar(site.replace(/^https?:\/\//, ""))}</a></div>
</td></tr></table></body></html>`;

  return { assunto: m.assunto, texto, html };
}

// O e-mail "sua licenca esta pronta": validacao e montagem (sem Deno, sem rede).
// Testado em supabase/functions/tests/enviar-chave.test.mjs.

import { SITE_PADRAO, montarCarta } from "../_compartilhado/carta.ts";

export type DadosDaChave = {
  nome?: string;
  email?: string;
  chave?: string;
  tipo?: string;
  expira_em?: string | null;
  max_computadores?: number;
  modulos?: string[];
};

export const ASSUNTO = "Sua licença DumTech está pronta";

export function uuidValido(texto: unknown): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(texto ?? ""));
}

export function emailValido(texto: unknown): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(String(texto ?? ""));
}

function dataCurta(valor: string): string {
  const [ano, mes, dia] = valor.slice(0, 10).split("-");
  return ano && mes && dia ? `${dia}/${mes}/${ano}` : valor;
}

/** O e-mail da licenca, no molde da DumTech. Tudo que vem do banco entra escapado no HTML. */
export function montarEmail(dados: DadosDaChave): { assunto: string; texto: string; html: string } {
  const modulos = (dados.modulos ?? []).filter(Boolean);
  const resumo: [string, string][] = [];
  if (modulos.length) resumo.push(["Módulos", modulos.join(", ")]);
  if (dados.expira_em) resumo.push(["Válida até", dataCurta(String(dados.expira_em))]);
  const maquinas = Number(dados.max_computadores);
  if (maquinas > 1) resumo.push(["Computadores", `até ${maquinas}`]);

  return montarCarta({
    assunto: ASSUNTO,
    etiqueta: "Licença",
    titulo: "Sua licença está pronta",
    nome: String(dados.nome ?? ""),
    previa: "A sua chave está aqui dentro, junto com o jeito de ativar.",
    blocos: [
      { p: "Que bom ter você com a gente! A sua licença da DumTech já está pronta para usar." },
      { chave: String(dados.chave ?? ""),
        nota: "Guarde com carinho: ela é sua e vale para ativar e reinstalar o programa." },
      ...(resumo.length ? [{ resumo }] : []),
      { p: "Para ativar é rapidinho:" },
      { passos: [
        "Abra o DumTech Hub e entre em Licença.",
        "Cole a chave e clique em Ativar.",
        "Pronto: os módulos aparecem na hora.",
      ] },
      { p: "Ainda não tem o programa no computador? É só baixar:" },
      { botao: { texto: "Baixar o DumTech Hub", link: `${SITE_PADRAO}/baixar/` } },
    ],
  });
}

/** "https://dumtechsolution.com/dumtechhub" -> "https://dumtechsolution.com".
 *
 * O navegador manda no `Origin` so esquema + host, nunca o caminho. O endereco
 * do site tem caminho desde que o Hub mudou para /dumtechhub (30/11/2026):
 * comparado inteiro, nunca bateria e o pagamento seria recusado. Qualquer
 * coisa que nao seja um endereco ("*", "") volta como veio. */
export function soOrigem(endereco: string): string {
  try {
    const url = new URL(endereco);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : endereco;
  } catch {
    return endereco;
  }
}

/** Quem pode chamar do navegador (o painel). Vazio = qualquer origem (o token decide). */
export function cabecalhosCors(origemPermitida: string, origemPedido: string | null): Record<string, string> {
  const permitida = soOrigem(origemPermitida);
  const origem = !permitida || permitida === "*" ? "*"
    : origemPedido === permitida ? permitida : "null";
  return {
    "Access-Control-Allow-Origin": origem,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
}

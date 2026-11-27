// Os tutoriais em video sao de quem usa o DumTech Hub (desde 27/11/2026).
//
// Entra quem chegou pelo botao "Tutoriais em video" do programa (o codigo ?t=
// de 15 minutos, de uso unico, o mesmo do "Upgrade de plano") ou quem este
// navegador ja conhece como cliente (js/memoria.js, 90 dias: vitalicio,
// assinante ou teste). Quem nao e cliente ve o convite para os planos.
//
// Limite honesto: e a porta da pagina, nao um cofre. Os arquivos continuam no
// site (a copia da loja que viaja dentro do Hub busca os videos daqui); o que
// muda e que ninguem chega ate eles sem passar por aqui.

import { reconhecer, tokenDaURL } from "../js/api.js";
import { lembrado, lembrar } from "../js/memoria.js";

const CLIENTE = new Set(["vitalicia", "assinatura", "teste"]);

function armazem() {
  try { return window.localStorage; } catch { return null; }
}

/** Tira o ?t= da barra (e de uso unico e nao serve para compartilhar); ?q= e o #video ficam. */
function semCodigo() {
  const params = new URLSearchParams(location.search);
  params.delete("t");
  const busca = params.toString();
  history.replaceState(null, "", `${location.pathname}${busca ? `?${busca}` : ""}${location.hash}`);
}

/** true = e cliente. Gasta o codigo do Hub (se veio um) e lembra de quem e. */
export async function eCliente() {
  const token = tokenDaURL();
  if (token) {
    const doHub = await reconhecer(token);
    semCodigo();
    if (doHub && CLIENTE.has(doHub.tipo)) {
      lembrar(armazem(), doHub);
      return true;
    }
  }
  return CLIENTE.has(lembrado(armazem())?.tipo ?? "");
}

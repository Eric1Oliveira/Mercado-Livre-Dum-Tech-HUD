// Pagina /assinatura/: o cliente cancela a assinatura sozinho.
//
//   sem ?c=   pede o link pelo e-mail (a resposta e a mesma com ou sem
//             assinatura: a pagina nunca diz quem e cliente)
//   com ?c=   o link do e-mail: mostra plano, valor e ate quando funciona, e
//             confirma. Quem cancela no Mercado Pago e quem encerra e o servidor
//             (Edge Function mensalidade, rota cancelar) - aqui nada e decidido.

import { cancelamento } from "./api.js";
import { CONFIG } from "./config.js";

/** O codigo do link do e-mail (?c=...), ou vazio. */
export function codigoDaURL(busca) {
  const codigo = new URLSearchParams(busca ?? "").get("c") ?? "";
  return /^[A-Za-z0-9_-]{40,64}$/.test(codigo) ? codigo : "";
}

/** O motivo que vai para a DumTech: a opcao escolhida e o que a pessoa escreveu. */
export function montarMotivo(opcao, detalhe) {
  const partes = [String(opcao ?? "").trim(), String(detalhe ?? "").trim()].filter(Boolean);
  return partes.join(" - ").slice(0, 500);
}

/** 2026-12-04 -> 04/12/2026 */
export function dataCurta(valor) {
  const achado = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(valor ?? ""));
  return achado ? `${achado[3]}/${achado[2]}/${achado[1]}` : "";
}

export function dinheiro(valor) {
  const numero = Number(valor);
  return Number.isFinite(numero) && numero > 0
    ? `${numero.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} por mês` : "";
}

const SEM_CONEXAO = "Sem conexão com a DumTech agora. Confira a internet e tente de novo.";

// -------------------------------------------------------------- a tela ----
if (typeof document !== "undefined") {
  const $ = (id) => document.getElementById(id);
  let codigo = codigoDaURL(location.search);

  const mostrar = (estado) => {
    for (const secao of document.querySelectorAll(".estado")) secao.hidden = secao.dataset.estado !== estado;
    window.scrollTo({ top: 0 });
  };
  const avisar = (id, texto, tom = "erro") => {
    $(id).textContent = texto;
    $(id).dataset.tom = tom;
  };
  if (CONFIG.WHATSAPP) {
    const texto = encodeURIComponent("Olá! Quero falar sobre a minha assinatura do DumTech Hub.");
    for (const link of document.querySelectorAll("[data-whatsapp]")) link.href = `https://wa.me/${CONFIG.WHATSAPP}?text=${texto}`;
  }
  for (const botao of document.querySelectorAll("[data-ir]")) {
    botao.addEventListener("click", () => {
      codigo = "";
      history.replaceState(null, "", location.pathname);  // o link vencido sai da barra
      mostrar(botao.dataset.ir);
      $("campo-email").focus();
    });
  }

  // 1. pedir o link
  $("form-pedir").addEventListener("submit", async (evento) => {
    evento.preventDefault();
    const email = $("campo-email").value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) {
      avisar("aviso-pedir", "Confira o e-mail: ele parece incompleto.");
      $("campo-email").focus();
      return;
    }
    $("pedir").disabled = true;
    avisar("aviso-pedir", "");
    const r = await cancelamento("pedir", { email });
    $("pedir").disabled = false;
    if (r?.ok) {
      $("email-enviado").textContent = email;
      mostrar("enviado");
      return;
    }
    avisar("aviso-pedir", r ? (r.mensagem || "Não deu para enviar agora. Tente de novo em instantes.") : SEM_CONEXAO);
  });

  // 2. o link do e-mail
  async function abrir() {
    mostrar("conferindo");
    const r = await cancelamento("ver", { codigo });
    if (!r) {
      $("link-ruim-texto").textContent = SEM_CONEXAO;
      mostrar("link-ruim");
      return;
    }
    if (r.erro === "ja_cancelada") return mostrar("ja-cancelada");
    if (!r.ok) {
      $("link-ruim-texto").textContent = r.mensagem || "Peça um novo: leva só um minuto.";
      mostrar("link-ruim");
      return;
    }
    const nome = String(r.nome || "").trim().split(/\s+/)[0];
    $("confirmar-titulo").textContent = nome ? `${nome}, confirme o cancelamento` : "Confirme o cancelamento";
    $("resumo-plano").textContent = r.plano || "—";
    $("linha-plano").hidden = !r.plano;
    $("resumo-valor").textContent = dinheiro(r.valor);
    $("linha-valor").hidden = !dinheiro(r.valor);
    $("resumo-ate").textContent = dataCurta(r.ate) || "o fim do período já pago";
    if (r.tipo === "teste") {
      $("rotulo-ate").textContent = "O seu teste continua até";
      $("explica-ate").textContent = "Até essa data o teste segue normal, e nada será cobrado. Depois, o programa fica só para consulta: você continua vendo e exportando tudo o que lançou.";
    }
    mostrar("confirmar");
  }

  // 3. confirmar
  $("form-confirmar").addEventListener("submit", async (evento) => {
    evento.preventDefault();
    const opcao = document.querySelector("input[name=motivo]:checked")?.value ?? "";
    const motivo = montarMotivo(opcao, $("campo-detalhe").value);
    $("confirmar").disabled = true;
    avisar("aviso-confirmar", "Cancelando…", "ok");
    const r = await cancelamento("confirmar", { codigo, motivo });
    $("confirmar").disabled = false;
    if (r?.ok) {
      const ate = dataCurta(r.ate);
      $("cancelada-texto").textContent = ate
        ? `Pronto. Nenhuma cobrança nova será feita, e o DumTech Hub funciona normalmente até ${ate}.`
        : "Pronto. Nenhuma cobrança nova será feita.";
      history.replaceState(null, "", location.pathname);  // o codigo usado sai da barra
      mostrar("cancelada");
      return;
    }
    if (r?.erro === "ja_cancelada") return mostrar("ja-cancelada");
    avisar("aviso-confirmar", r ? (r.mensagem || "Não deu para cancelar agora. Tente de novo em instantes.") : SEM_CONEXAO);
  });

  if (codigo) abrir();
  else mostrar("pedir");
}

// A etapa do cartao: o Card Payment Brick do Mercado Pago, embutido na pagina.
//
// O cartao nunca passa pelo nosso servidor: o Brick devolve um token, e o
// servidor (mensalidade/assinar) cria a assinatura com o valor DO PEDIDO
// gravado la. As regras puras (quando aparece, o que diz) sao testadas em
// tests/cartao.test.mjs; o resto so existe no navegador.

const SDK = "https://sdk.mercadopago.com/js/v2";
const CHAVE_PUBLICA = /^(APP_USR|TEST)-[0-9a-f-]{20,}$/i;

/** O cartao aparece se a cobranca automatica esta ligada, ha chave publica e o cadastro abriu um pedido. */
export function podeUsarCartao(config, chavePublica, resposta) {
  return config?.automatica === true && CHAVE_PUBLICA.test(String(chavePublica ?? ""))
    && Boolean(resposta?.pedido) && Boolean(resposta?.segredo);
}

/** A resposta de mensalidade/assinar em frase para quem esta pagando. */
export function mensagemDoCartao(resposta) {
  if (!resposta) return "Sem conexão com a DumTech agora. Confira a internet e tente de novo.";
  if (resposta.erro === "indisponivel") {
    return "A assinatura com cartão não está disponível agora. Chame a gente no WhatsApp que a gente resolve na hora.";
  }
  if (resposta.erro === "temporario") return "O Mercado Pago não respondeu agora. Tente de novo em instantes.";
  return String(resposta.mensagem || "Não deu certo agora. Confira os dados do cartão e tente de novo.");
}

/** "A primeira cobrança é em 11/11/2026, quando o seu teste terminaria." */
export function textoDoInicio(inicio) {
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(inicio ?? ""));
  if (!partes) return "";
  return `A primeira cobrança é em ${partes[3]}/${partes[2]}/${partes[1]}, quando o seu teste terminaria.`;
}

/**
 * O nonce do script-src da pagina. O SDK do MP roda o script antifraude dele
 * (impressao do aparelho, gerado a cada visita) inline: com o nonce passado em
 * deviceProfileCspNonce ele roda sem liberar 'unsafe-inline' para a pagina toda.
 */
export function nonceDaPolitica(politica) {
  return /'nonce-([A-Za-z0-9+/_=-]+)'/.exec(String(politica ?? ""))?.[1] ?? "";
}

// ------------------------------------------------------------ navegador --
let sdk = null;

function nonceDaPagina() {
  const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
  return nonceDaPolitica(/script-src ([^;]*)/.exec(meta?.content ?? "")?.[1]);
}

function carregarSdk() {
  if (window.MercadoPago) return Promise.resolve();
  sdk ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SDK;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      sdk = null;
      reject(new Error("sdk"));
    };
    document.head.append(script);
  });
  return sdk;
}

/**
 * Monta o Brick em `idDoLugar`. `aoPagar(token)` devolve uma Promise: resolvida,
 * o Brick para de girar. Devolve { fechar } ou lanca se o SDK nao carregar.
 */
export async function abrirCartao({ idDoLugar, chavePublica, valor, email, aoPagar, aoFalhar }) {
  await carregarSdk();
  const nonce = nonceDaPagina();
  const mp = new window.MercadoPago(chavePublica, { locale: "pt-BR", ...(nonce ? { deviceProfileCspNonce: nonce } : {}) });
  const controle = await mp.bricks().create("cardPayment", idDoLugar, {
    initialization: { amount: Number(valor), payer: { email } },
    customization: {
      visual: {
        hideFormTitle: true,
        texts: { formSubmit: "Assinar" },
        style: { theme: "default", customVariables: { baseColor: "#7353F6", borderRadiusLarge: "14px" } },
      },
      paymentMethods: { maxInstallments: 1, types: { excluded: ["debit_card"] } },
    },
    callbacks: {
      onReady: () => {},
      onSubmit: (dados) => aoPagar(String(dados?.token ?? "")),
      onError: (erro) => aoFalhar?.(erro),
    },
  });
  return { fechar: () => controle?.unmount?.() };
}

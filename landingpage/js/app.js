// A pagina inicial do plano mensal: liga os motores (plano.js e conteudo.js)
// na tela. Regra de negocio nenhuma mora aqui.
//
// O que vem do painel: os planos (os cartoes), os precos, os textos publicados
// e a faixa de aviso - tudo por dumtech_mensalidade_publica. Enquanto ela nao
// responde, os cartoes ficam em esboco e o resto pinta com o padrao.
// Desde 27/11/2026 o site vende SO plano: nada de modulo avulso.
//
// Quem e VITALICIO nunca e empurrado para a mensalidade: a pagina esconde o
// plano, o cadastro e a faixa de aviso, e mostra o WhatsApp.
//
// CLIENTE (veio pelo Hub, ou este navegador ja o conhece) ve tambem os
// tutoriais em video: o passo a passo e de quem usa o programa.

import {
  assinarComCartao, cadastrar, carregarMensalidade, conferirCupomMensal, cupomDaURL, kitDaURL, reconhecer, tokenDaURL,
} from "./api.js";
import { abrirCartao, mensagemDoCartao, podeUsarCartao, textoDoInicio } from "./cartao.js";
import { CONFIG } from "./config.js";
import { mesclar, pedacos, previaGuardada, valoresDosMarcadores } from "./conteudo.js";
import { MODULOS } from "./dados.js";
import { esquecer, lembrado, lembrar } from "./memoria.js";
import {
  CONFIG_PADRAO, aplicarCupom, codigoDeCupom, comConfig, configDoServidor, criarPlano, descontoDe, dinheiro,
  escolherPronto, modulosDaVitrine, nomeDoModulo, partesDoPreco, perfil, planoAtual, planoQueCobre,
  problemaNoCadastro, resumo, tirarCupom,
} from "./plano.js";

const $ = (id) => document.getElementById(id);
const svgNS = "http://www.w3.org/2000/svg";
const CHAVE_AVISO = "dumtech.aviso.fechado";
// o tique e o traco das linhas de modulo dos cartoes
const TIQUE = "M5 12.5l4.2 4.2L19 7";
const TRACO = "M7.5 12h9";

let plano = criarPlano(CONFIG_PADRAO);
let conteudo = mesclar({});
let modo = "teste";
let cliente = null;
let emPrevia = false;
let servidorFalhou = false;
let pedidoDoHub = []; // os modulos que o "Fazer upgrade" do Hub pediu (?kit=agenda)
let linhasAntes = new Set();

// ============================================================== abertura ===
// (chamada no fim do arquivo: as funcoes declaradas com const ja existem la)
function iniciar() {
  // o painel abre a pagina com ?previa=1 depois de guardar o rascunho aqui
  if (new URLSearchParams(location.search).has("previa")) {
    const previa = previaGuardada(armazem());
    if (previa) {
      conteudo = mesclar(previa);
      emPrevia = true;
      $("previa").hidden = false;
    }
  }

  ligarTour();
  ligarModos();
  ligarTopo();
  ligarCupom();
  $("formulario").addEventListener("submit", enviar);
  $("nao-sou-eu").addEventListener("click", naoSouEu);
  $("aviso-fechar").addEventListener("click", fecharAviso);

  // 1. PINTA NA HORA: quem o navegador lembra e o que o Hub pediu
  cliente = lembrado(armazem());
  pedidoDoHub = kitDaURL();
  desenharTudo();
  if (cliente) aplicarCliente(cliente);

  // 2. DEPOIS, sem pressa: o que o painel definiu e quem chegou pelo Hub
  carregarMensalidade().then((bruto) => {
    const config = configDoServidor(bruto);
    if (!config) {
      servidorFalhou = true; // os cartoes saem do esboco com a base de seguranca
      desenharTudo();
      return;
    }
    plano = escolherPeloHub(comConfig(plano, config));
    if (!emPrevia) conteudo = mesclar(bruto.conteudo);
    mostrarAviso(bruto.aviso);
    desenharTudo();
    const cupom = codigoDeCupom(cupomDaURL());
    if (cupom) aplicarCodigo(cupom);
  });
  reconhecer(tokenDaURL()).then((doHub) => {
    if (!doHub) return;
    cliente = lembrar(armazem(), doHub) || doHub;
    plano = escolherPeloHub(plano);
    aplicarCliente(cliente);
    desenharPlanos();
    atualizarPlano();
    // tirou o codigo da barra: ele e de uso unico e nao serve para compartilhar
    history.replaceState(null, "", location.pathname + location.hash);
  });
}

function armazem() {
  try { return window.localStorage; } catch { return null; }
}

function desenharTudo() {
  aplicarTextos();
  desenharPlanos();
  desenharGuia();
  atualizarPlano();
}

// =============================================================== textos ===
const caminho = (objeto, texto) => texto.split(".").reduce((atual, chave) => atual?.[chave], objeto);

/** Texto com marcadores -> nos de texto, com o valor em destaque. Nunca HTML. */
function preencherNo(alvo, texto, valores) {
  alvo.replaceChildren(...pedacos(texto, valores).map((p) => {
    if (p.texto !== undefined) return document.createTextNode(p.texto);
    const destaque = document.createElement("b");
    destaque.textContent = p.valor;
    return destaque;
  }));
}

function aplicarTextos() {
  const valores = valoresDosMarcadores(plano.config);
  // antes do servidor responder o preco do HTML vale mais que o padrao: nao pisca preco errado
  const esperar = (texto) => plano.config.local && /\{preco_/.test(texto);
  for (const alvo of document.querySelectorAll("[data-texto]")) {
    const texto = caminho(conteudo, alvo.dataset.texto);
    if (typeof texto === "string" && !esperar(texto)) preencherNo(alvo, texto, valores);
  }
  const lista = (id, itens, montar) => $(id).replaceChildren(...itens.map(montar));
  // o item e flex (o tique + o texto): o texto vai num span so, senao o
  // destaque do marcador vira um terceiro item, com espaco sobrando
  const itemDeLista = (texto) => {
    const li = document.createElement("li");
    const span = document.createElement("span");
    preencherNo(span, texto, valores);
    li.append(span);
    return li;
  };
  lista("fatos", conteudo.fatos, itemDeLista);
  lista("inclui", conteudo.inclui, itemDeLista);
  lista("passos", conteudo.passos, (passo) => {
    const li = document.createElement("li");
    const titulo = document.createElement("h3");
    const texto = document.createElement("p");
    preencherNo(titulo, passo.titulo, valores);
    preencherNo(texto, passo.texto, valores);
    li.append(titulo, texto);
    return li;
  });
  lista("duvidas-lista", conteudo.duvidas.itens, (item) => {
    const detalhe = document.createElement("details");
    const pergunta = document.createElement("summary");
    const resposta = document.createElement("p");
    preencherNo(pergunta, item.pergunta, valores);
    preencherNo(resposta, item.resposta, valores);
    detalhe.append(pergunta, resposta);
    return detalhe;
  });
  for (const link of document.querySelectorAll("[data-whatsapp]")) {
    link.href = linkWhatsApp(link.dataset.whatsapp);
  }
  $("rodape-whatsapp").textContent = `WhatsApp ${telefoneLegivel(conteudo.whatsapp)}`;
  for (const el of document.querySelectorAll("[data-dias-teste]")) el.textContent = String(plano.config.diasTeste);
}

const linkWhatsApp = (texto = "") =>
  `https://wa.me/${conteudo.whatsapp}${texto ? `?text=${encodeURIComponent(texto)}` : ""}`;

function telefoneLegivel(numero) {
  const d = String(numero).replace(/^55/, "");
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : numero;
}

function listaDeNomes(codigos) {
  const nomes = codigos.map(nomeDoModulo);
  return nomes.length <= 1 ? (nomes[0] ?? "") : `${nomes.slice(0, -1).join(", ")} e ${nomes.at(-1)}`;
}

function desenho(caminhoSvg, espessura = "1.9") {
  const svg = document.createElementNS(svgNS, "svg");
  for (const [nome, valor] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    "stroke-width": espessura, "stroke-linecap": "round", "stroke-linejoin": "round" })) svg.setAttribute(nome, valor);
  const traco = document.createElementNS(svgNS, "path");
  traco.setAttribute("d", caminhoSvg);
  svg.append(traco);
  return svg;
}

const icone = (codigo) => desenho(MODULOS.find((m) => m.codigo === codigo)?.icone ?? "");
const corDe = (codigo) => MODULOS.find((m) => m.codigo === codigo)?.cor ?? "#7353f6";
const dataCurta = (iso) => iso.split("-").reverse().slice(0, 2).join("/");

function elemento(tag, classe = "", texto = "") {
  const el = document.createElement(tag);
  if (classe) el.className = classe;
  if (texto) el.textContent = texto;
  return el;
}

// ============================================================== os planos ===
/** O "Fazer upgrade" de um modulo, no Hub, chega com ?kit=agenda: ja vem escolhido o plano que tem. */
function escolherPeloHub(atual) {
  const id = idQueCobre(atual.config);
  return id && !atual.cupom ? escolherPronto(atual, id) : atual;
}

/** O plano mais barato com o que o Hub pediu (somado ao que o assinante ja tem). */
function idQueCobre(config) {
  if (!pedidoDoHub.length) return null;
  const meus = cliente?.tipo === "assinatura" ? cliente.produtos : [];
  return planoQueCobre(config, [...meus, ...pedidoDoHub]) ?? planoQueCobre(config, pedidoDoHub);
}

/** Os planos da vitrine. Sem nenhum (ou sem servidor), a base sozinha: a pagina nunca fica sem preco. */
function planosDaVitrine() {
  const { config } = plano;
  if (config.planos.length) return config.planos;
  return [{ id: null, nome: "Plano base", descricao: "", modulos: config.base, preco: config.precoBase,
            precoCheio: null, promoRotulo: "", promoAte: "", destaque: false, assinavel: true }];
}

function desenharPlanos() {
  const lugar = $("planos");
  if (plano.config.local && !servidorFalhou) return; // ainda em esboco
  const planos = planosDaVitrine();
  const linhas = modulosDaVitrine(planos);
  const atual = cliente?.tipo === "assinatura" ? planoAtual(plano.config, cliente.produtos) : null;
  const pedido = idQueCobre(plano.config);
  lugar.removeAttribute("aria-busy");
  lugar.dataset.quantos = String(planos.length);
  lugar.style.setProperty("--colunas", String(planos.length <= 4 ? planos.length : 3));
  lugar.replaceChildren(...planos.map((p, indice) => cartaoDoPlano(p, indice, linhas, {
    atual: p.id !== null && p.id === atual,
    pedido: p.id !== null && p.id === pedido,
  })));
}

/**
 * Um cartao: seis faixas (selos, nome, para quem e, preco, botoes, modulos).
 * As faixas batem de um cartao para o outro (subgrid no CSS): o preco de todos
 * fica na mesma altura, por maior que seja a descricao de um deles.
 */
function cartaoDoPlano(p, indice, linhas, { atual, pedido }) {
  const cartao = elemento("article", "plano-cartao");
  cartao.dataset.destaque = p.destaque ? "sim" : "nao";
  if (atual) cartao.dataset.atual = "sim";
  const idNome = `plano-nome-${indice}`;
  cartao.setAttribute("aria-labelledby", idNome);

  // 1. os selos: quantos modulos, e o que este plano tem de especial
  const tem = new Set(p.modulos);
  const todos = tem.size === MODULOS.length && MODULOS.every((m) => tem.has(m.codigo));
  const selos = elemento("div", "plano-selos");
  const desconto = descontoDe(p.preco, p.precoCheio);
  if (atual) selos.append(selo("Seu plano atual", "atual"));
  if (p.destaque) selos.append(selo("Recomendado", "destaque"));
  selos.append(selo(todos ? `Todos os ${tem.size} módulos` : `${tem.size} ${tem.size === 1 ? "módulo" : "módulos"}`, "conta"));
  if (desconto) selos.append(selo(`−${desconto}%`, "promo"));
  if (pedido && !atual) selos.append(selo(`Tem ${listaDeNomes(pedidoDoHub)}`, "pedido"));

  // 2 e 3. o nome e para quem e
  const nome = elemento("h3", "plano-nome", p.nome);
  nome.id = idNome;
  const descricao = elemento("p", "plano-descricao", p.descricao);

  // 4. o preco
  const preco = elemento("div", "plano-preco");
  preco.append(precoGrande(p.preco));
  if (p.precoCheio) preco.append(linhaDaPromo(p));

  // 5. os botoes
  const acoes = elemento("div", "plano-acoes");
  acoes.append(botaoDoPlano(p, atual));
  if (perfil(cliente) === "novo") {
    const testar = elemento("a", "plano-testar", `ou teste ${plano.config.diasTeste} dias grátis, sem cartão`);
    testar.href = "#comecar";
    testar.dataset.modo = "teste";
    acoes.append(testar);
  }

  // 6. os modulos: a mesma lista em todo cartao; o que o plano nao tem fica apagado
  const modulos = elemento("div", "plano-modulos");
  modulos.append(elemento("p", "plano-conta", "Módulos"));
  const lista = elemento("ul", "plano-lista");
  for (const codigo of linhas) {
    const inclui = tem.has(codigo);
    const li = elemento("li");
    li.dataset.tem = inclui ? "sim" : "nao";
    li.style.setProperty("--cor", corDe(codigo));
    const marca = elemento("span", "plano-lista-icone");
    marca.setAttribute("aria-hidden", "true");
    marca.append(icone(codigo));
    const sinal = elemento("span", "plano-lista-sinal");
    sinal.setAttribute("aria-hidden", "true");
    sinal.append(desenho(inclui ? TIQUE : TRACO, "2.2"));
    li.append(marca, elemento("span", "plano-lista-nome", nomeDoModulo(codigo)), sinal);
    if (!inclui) li.append(elemento("span", "so-leitor", " (não inclui)"));
    lista.append(li);
  }
  modulos.append(lista);

  cartao.append(selos, nome, descricao, preco, acoes, modulos);
  return cartao;
}

const selo = (texto, tom) => {
  const s = elemento("span", "selo", texto);
  s.dataset.tom = tom;
  return s;
};

/** "R$ 119,90/mês" grande, com os centavos menores. O leitor de tela ouve o valor inteiro. */
function precoGrande(valor) {
  const { inteiro, centavos } = partesDoPreco(valor);
  const linha = elemento("p", "preco");
  const visual = elemento("span", "preco-visual");
  visual.setAttribute("aria-hidden", "true");
  visual.append(elemento("span", "preco-moeda", "R$"), elemento("span", "preco-inteiro", inteiro),
                elemento("span", "preco-centavos", `,${centavos}`), elemento("span", "preco-mes", "/mês"));
  linha.append(visual, elemento("span", "so-leitor", `${dinheiro(valor)} por mês`));
  return linha;
}

function linhaDaPromo(p) {
  const de = elemento("p", "preco-de");
  const ate = p.promoAte ? `, até ${dataCurta(p.promoAte)}` : "";
  de.append("de ", elemento("s", "", dinheiro(p.precoCheio)), ` · ${p.promoRotulo || "Promoção"}${ate}`);
  return de;
}

function botaoDoPlano(p, atual) {
  if (atual) {
    const igual = elemento("span", "botao botao-largo botao-atual", "Este é o seu plano");
    igual.setAttribute("aria-disabled", "true");
    return igual;
  }
  const texto = cliente?.tipo === "assinatura" ? "Mudar para este plano" : "Assinar este plano";
  const botao = elemento("a", `botao botao-largo ${p.destaque ? "botao-primario" : "botao-claro"}`);
  ligarAssinar(botao, p, texto, () => {
    plano = p.id ? escolherPronto(plano, p.id) : criarPlano(plano.config);
    limparCupom();
  });
  return botao;
}

/** Com link (ou cartao) vai para o cadastro; sem, para o WhatsApp. */
function ligarAssinar(botao, p, texto, aoEscolher) {
  if (p.assinavel) {
    botao.textContent = texto;
    botao.href = "#comecar";
    botao.dataset.modo = "assinar";
  } else {
    botao.textContent = "Assinar pelo WhatsApp";
    botao.href = linkWhatsApp(`Olá! Quero assinar o DumTech Hub: ${p.nome} (${dinheiro(p.preco)} por mês).`);
    botao.target = "_blank";
    botao.rel = "noopener";
  }
  botao.addEventListener("click", () => {
    aoEscolher?.();
    atualizarPlano();
  });
}

/** O plano que o cupom libera: um cartao deitado acima dos outros, com o proprio botao. */
function desenharCupomPlano() {
  const lugar = $("cupom-plano");
  const cupom = plano.cupom;
  lugar.hidden = !cupom;
  if (!cupom) {
    lugar.replaceChildren();
    return;
  }
  const p = cupom.plano;
  const texto = elemento("div", "cupom-plano-texto");
  const selos = elemento("div", "plano-selos");
  selos.append(selo(`Cupom ${cupom.codigo}`, "promo"));
  texto.append(selos, elemento("h3", "plano-nome", p.nome));
  if (cupom.descricao || p.descricao) texto.append(elemento("p", "plano-descricao", cupom.descricao || p.descricao));
  texto.append(elemento("p", "cupom-plano-modulos", p.modulos.map(nomeDoModulo).join(" · ")));

  const preco = elemento("div", "plano-preco");
  preco.append(precoGrande(p.preco));
  if (p.precoCheio) preco.append(linhaDaPromo(p));

  const acoes = elemento("div", "plano-acoes");
  const assinar = elemento("a", "botao botao-primario botao-largo");
  ligarAssinar(assinar, p, "Assinar com o cupom");
  const tirar = elemento("button", "link-discreto", "Tirar cupom");
  tirar.type = "button";
  tirar.addEventListener("click", () => {
    plano = tirarCupom(plano);
    avisarCupom("");
    atualizarPlano();
  });
  acoes.append(assinar, tirar);
  lugar.replaceChildren(texto, preco, acoes);
}

/** O que cada modulo faz: uma frase por modulo que algum plano tem (as de Textos do site). */
function desenharGuia() {
  const guia = $("modulos-lista");
  const esperando = plano.config.local && !servidorFalhou;
  const linhas = esperando ? [] : modulosDaVitrine(planosDaVitrine());
  guia.closest(".modulos-guia").hidden = !linhas.length;
  guia.replaceChildren(...linhas.map((codigo) => {
    const item = elemento("div", "modulos-item");
    item.style.setProperty("--cor", corDe(codigo));
    const termo = elemento("dt");
    const marca = elemento("span", "plano-lista-icone");
    marca.setAttribute("aria-hidden", "true");
    marca.append(icone(codigo));
    termo.append(marca, nomeDoModulo(codigo));
    const frase = conteudo.modulos?.[codigo]?.frase || MODULOS.find((m) => m.codigo === codigo)?.descricao || "";
    item.append(termo, elemento("dd", "", frase));
    return item;
  }));
}

// ============================================================== o pedido ===
function atualizarPlano() {
  desenharCupomPlano();
  atualizarModo();
}

/** O cupom de balcao do pedido: uma linha para cada coisa; a que acabou de entrar "imprime". */
function desenharCupom(r) {
  const dias = plano.config.diasTeste;
  const assinando = modo === "assinar";
  const linhas = assinando ? r.linhas
    : [{ texto: `Teste grátis · ${dias} dias`, valor: 0, detalhe: "Todos os módulos liberados" }];
  const curto = (valor) => Number(valor).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  $("cupom-tipo").textContent = assinando ? "plano mensal" : "teste grátis";
  const agora = new Set(linhas.map((l) => l.texto));
  $("cupom-linhas").replaceChildren(...linhas.map((linha) => {
    const li = elemento("li", `cupom-linha${linhasAntes.size && !linhasAntes.has(linha.texto) ? " nova" : ""}`);
    if (linha.valor === null) li.classList.add("cupom-linha-cupom");
    li.append(elemento("span", "", linha.texto), elemento("span", "", linha.valor === null ? "" : curto(linha.valor)));
    if (linha.detalhe) li.append(elemento("small", "", linha.detalhe));
    return li;
  }));
  linhasAntes = agora;

  const promo = $("cupom-promo");
  promo.hidden = !(assinando && r.totalCheio);
  if (assinando && r.totalCheio) {
    const ate = r.ate ? ` até ${dataCurta(r.ate)}` : "";
    promo.replaceChildren(elemento("span", "", `${r.rotulo || "Promoção"}${ate}`),
                          elemento("s", "", dinheiro(r.totalCheio)));
  }
  $("cupom-total-rotulo").textContent = assinando ? "TOTAL POR MÊS" : "TOTAL HOJE";
  $("cupom-total").textContent = dinheiro(assinando ? r.total : 0);
  $("cupom-rodape").textContent = assinando
    ? "Está no teste? A 1ª cobrança só vem quando ele terminar."
    : "Sem cartão. Depois do teste, você escolhe o plano.";
  $("cupom-mudar").hidden = !assinando;
}

// ================================================================== cupom ==
function ligarCupom() {
  $("cupom-abrir").addEventListener("click", () => {
    $("cupom-form").hidden = false;
    $("cupom-abrir").hidden = true;
    $("cupom-codigo").focus();
  });
  $("cupom-form").addEventListener("submit", (evento) => {
    evento.preventDefault();
    const codigo = codigoDeCupom($("cupom-codigo").value);
    if (!codigo) return avisarCupom("Confira o código: só letras, números e traço.", "erro");
    aplicarCodigo(codigo);
  });
}

async function aplicarCodigo(codigo) {
  $("cupom-form").hidden = false;
  $("cupom-abrir").hidden = true;
  $("cupom-codigo").value = codigo;
  avisarCupom("Conferindo o cupom…");
  const resposta = await conferirCupomMensal(codigo);
  if (!resposta?.ok) return avisarCupom(resposta?.mensagem || "Esse cupom não vale mais.", "erro");
  plano = aplicarCupom(plano, resposta);
  const r = resumo(plano);
  avisarCupom(`Cupom ${r.pedido.cupom} aplicado: ${r.nome} por ${dinheiro(r.total)} por mês. O plano dele está acima.`, "ok");
  atualizarPlano();
}

function avisarCupom(texto, tom = "") {
  const aviso = $("cupom-aviso");
  aviso.dataset.tom = tom;
  aviso.replaceChildren(texto);
}

/** Escolheu outro plano: o cupom sai, e o aviso dele tambem. */
function limparCupom() {
  if ($("cupom-aviso").dataset.tom === "ok") avisarCupom("");
}

// ======================================================== faixa de aviso ==
function mostrarAviso(aviso) {
  const faixa = $("aviso");
  let fechado = "";
  try { fechado = armazem()?.getItem(CHAVE_AVISO) ?? ""; } catch { /* aba anonima */ }
  if (!aviso?.texto || fechado === aviso.id) {
    faixa.hidden = true;
    return;
  }
  faixa.dataset.tom = ["violeta", "verde", "ambar"].includes(aviso.tom) ? aviso.tom : "violeta";
  faixa.dataset.id = aviso.id;
  const texto = $("aviso-texto");
  if (/^(https:\/\/|#)/.test(aviso.link || "")) {
    const link = elemento("a", "", aviso.texto);
    link.href = aviso.link;
    if (aviso.link.startsWith("https://")) {
      link.target = "_blank";
      link.rel = "noopener";
    }
    texto.replaceChildren(link);
  } else {
    texto.replaceChildren(aviso.texto);
  }
  faixa.hidden = false;
}

function fecharAviso() {
  try { armazem()?.setItem(CHAVE_AVISO, $("aviso").dataset.id || ""); } catch { /* aba anonima */ }
  $("aviso").hidden = true;
}

// ============================================================ testar/assinar ==
function ligarModos() {
  // todo link ou botao com data-modo escolhe o modo; o link ainda rola ate o formulario
  document.addEventListener("click", (evento) => {
    const alvo = evento.target.closest("[data-modo]");
    if (!alvo) return;
    modo = alvo.dataset.modo === "assinar" ? "assinar" : "teste";
    atualizarModo();
  });
}

function atualizarModo() {
  const r = resumo(plano);
  for (const botao of document.querySelectorAll(".modos [data-modo]")) {
    botao.setAttribute("aria-checked", String(botao.dataset.modo === modo));
  }
  $("explica-teste").hidden = modo !== "teste";
  $("explica-assinar").hidden = modo !== "assinar";
  const comCartao = cartaoLigado();
  $("explica-assinar").textContent = comCartao ? EXPLICA_CARTAO
    : "A chave chega no seu e-mail e você já pode usar o programa. Para o pagamento, a gente chama você no WhatsApp.";
  desenharCupom(r);

  const enviarBotao = $("enviar");
  if (!enviarBotao.disabled) {
    enviarBotao.textContent = modo === "teste" ? "Receber minha chave"
      : comCartao ? "Continuar para o cartão"
      : r.assinavel ? "Continuar para o pagamento" : "Enviar e combinar pelo WhatsApp";
  }
}

// o texto da etapa do cartao fica no HTML (e o que aparece antes do servidor responder)
const EXPLICA_CARTAO = document.getElementById("explica-assinar")?.textContent.trim() ?? "";

/** O cartao no site: cobranca automatica ligada no painel e a chave publica configurada. */
const cartaoLigado = () => plano.config.automatica === true && Boolean(CONFIG.MP_PUBLIC_KEY);

// ============================================================= o cadastro ==
async function enviar(evento) {
  evento.preventDefault();
  const dados = {
    nome: $("campo-nome").value.trim(),
    email: $("campo-email").value.trim(),
    whatsapp: $("campo-whatsapp").value.trim(),
  };
  const aviso = $("aviso-form");
  const problema = problemaNoCadastro(dados);
  if (problema) {
    aviso.textContent = problema;
    return;
  }
  aviso.textContent = "";

  const { pedido } = resumo(plano);
  const botao = $("enviar");
  botao.disabled = true;
  botao.textContent = "Enviando…";
  const resposta = await cadastrar({ ...dados, ...pedido, assinar: modo === "assinar" });
  botao.disabled = false;
  atualizarModo();

  if (!resposta.ok) {
    aviso.textContent = resposta.mensagem;
    return;
  }
  // da proxima vez a pagina ja sabe o nome (o tipo so vem pelo Hub)
  lembrar(armazem(), { nome: dados.nome, email: dados.email, produtos: [], tipo: cliente?.tipo || "" });
  mostrarPronto(dados.email, resposta);
}

function mostrarPronto(email, resposta) {
  $("formulario").hidden = true;
  const pronto = $("pronto");
  pronto.hidden = false;

  const assinando = modo === "assinar";
  if (assinando && podeUsarCartao(plano.config, CONFIG.MP_PUBLIC_KEY, resposta)) {
    mostrarCartao(email, resposta);
    return;
  }
  $("pronto-titulo").textContent = assinando && resposta.link
    ? "Falta só o pagamento." : "Pronto! Confira o seu e-mail.";
  $("pronto-texto").textContent = assinando && resposta.link
    ? `Mandamos a sua chave para ${email}, e você já pode instalar e usar. Para assinar, conclua o pagamento na página da InfinitePay.`
    : `Mandamos a chave e o link para baixar o programa para ${email}. Se não aparecer em alguns minutos, olhe também a caixa de spam.`;

  const acoes = $("pronto-acoes");
  acoes.replaceChildren();
  if (assinando && resposta.link) {
    acoes.append(botaoLink("Continuar para o pagamento", resposta.link, "botao-primario", true));
  } else if (assinando) {
    $("pronto-texto").textContent += " Para assinar, a gente vai chamar você no WhatsApp para combinar o pagamento.";
    acoes.append(botaoLink("Chamar a DumTech agora", linkWhatsApp(`Olá! Acabei de pedir a assinatura do DumTech Hub (${email}).`),
                           "botao-whatsapp", true));
  }
  acoes.append(botaoLink("Baixar o DumTech Hub", "baixar/", assinando ? "botao-claro" : "botao-primario"));
  pronto.focus();
}

// ======================================================= a etapa do cartao ==
async function mostrarCartao(email, resposta) {
  const r = resumo(plano);
  const valor = Number(resposta.valor ?? r.total);
  const etapa = $("cartao-etapa");
  const aviso = $("cartao-aviso");
  $("pronto-titulo").textContent = "Falta só o cartão.";
  $("pronto-texto").textContent = `A sua chave já foi para ${email}. Coloque o cartão abaixo para assinar. ` +
    "Se você está no teste, nada é cobrado antes de ele terminar.";
  $("cartao-resumo").replaceChildren(elemento("span", "", r.nome), elemento("b", "", `${dinheiro(valor)} por mês`));
  aviso.textContent = "";
  etapa.hidden = false;
  $("pronto-acoes").replaceChildren(botaoLink("Baixar o DumTech Hub", "baixar/", "botao-claro"));
  $("pronto").focus();

  let controle = null;
  try {
    controle = await abrirCartao({
      idDoLugar: "cartao-brick",
      chavePublica: CONFIG.MP_PUBLIC_KEY,
      valor,
      email,
      aoPagar: async (token) => {
        aviso.textContent = "";
        const resultado = await assinarComCartao({ pedido: resposta.pedido, segredo: resposta.segredo, token });
        if (resultado?.ok) {
          controle?.fechar();
          assinaturaFeita(email, resultado);
          return;
        }
        aviso.textContent = mensagemDoCartao(resultado);
        if (["indisponivel", "pedido", "ja_assina"].includes(resultado?.erro)) oferecerWhatsApp(email);
        // recusado: o formulario do cartao continua aberto para tentar de novo
        throw new Error("recusado");
      },
      aoFalhar: () => {
        aviso.textContent = "O formulário do cartão não carregou direito. Atualize a página ou chame a gente no WhatsApp.";
      },
    });
  } catch {
    etapa.hidden = true;
    $("pronto-texto").textContent = `A sua chave já foi para ${email}. O formulário do cartão não abriu agora: ` +
      "chame a gente no WhatsApp que a gente conclui a sua assinatura.";
    oferecerWhatsApp(email);
  }
}

function assinaturaFeita(email, resultado) {
  $("cartao-etapa").hidden = true;
  $("pronto-titulo").textContent = resultado.pendente ? "Recebemos o seu cartão!" : "Assinatura confirmada!";
  $("pronto-texto").textContent = resultado.pendente
    ? `A confirmação chega em ${email} em alguns minutos. Pode instalar e usar o programa normalmente.`
    : `Mandamos a confirmação para ${email}. ${textoDoInicio(resultado.inicio)} Obrigado pela confiança!`.replace("  ", " ");
  $("pronto-acoes").replaceChildren(botaoLink("Baixar o DumTech Hub", "baixar/", "botao-primario"));
  $("pronto").focus();
}

function oferecerWhatsApp(email) {
  const acoes = $("pronto-acoes");
  if (acoes.querySelector(".botao-whatsapp")) return;
  acoes.prepend(botaoLink("Chamar a DumTech no WhatsApp",
    linkWhatsApp(`Olá! Quero concluir a assinatura do DumTech Hub (${email}).`), "botao-whatsapp", true));
}

function botaoLink(texto, href, classe, foraDaPagina = false) {
  const link = document.createElement("a");
  link.className = `botao botao-grande botao-largo ${classe}`;
  link.textContent = texto;
  link.href = href;
  if (foraDaPagina) {
    link.target = "_blank";
    link.rel = "noopener";
  }
  return link;
}

// ====================================================== quem chegou pelo Hub ==
function aplicarCliente(quem) {
  const primeiro = String(quem.nome || "").trim().split(/\s+/)[0];
  if (quem.nome) $("campo-nome").value ||= quem.nome;
  if (quem.email) $("campo-email").value ||= quem.email;

  const tipo = perfil(quem);
  if (tipo === "novo") return; // so lembrado pelo navegador: o formulario ja vem preenchido

  // cliente: os tutoriais em video aparecem (no topo, no rodape e aqui)
  for (const link of document.querySelectorAll("[data-so-cliente]")) link.hidden = false;
  $("saudacao").hidden = false;
  $("hero-acoes").hidden = true;
  $("hero-nota").hidden = true;
  $("saudacao-titulo").textContent = primeiro ? `Olá, ${primeiro}!` : "Olá!";
  const acoes = $("saudacao-acoes");
  acoes.replaceChildren();
  const tutoriais = botaoCurto("Tutoriais em vídeo", "passo-a-passo/", "botao-claro");

  if (tipo === "vitalicio") {
    document.body.classList.add("vitalicio");
    $("saudacao-texto").textContent =
      "A sua licença DumTech é vitalícia: ela continua sua para sempre, sem mensalidade, e as atualizações " +
      "seguem chegando. Os tutoriais em vídeo mostram cada tarefa no programa, e a gente atende no WhatsApp.";
    acoes.append(
      botaoCurto("Falar com a DumTech", linkWhatsApp(
        `Olá! Sou cliente da DumTech${quem.email ? ` (${quem.email})` : ""} e quero tirar uma dúvida.`), "botao-whatsapp", true),
      tutoriais,
      botaoCurto("Baixar o DumTech Hub", "baixar/", "botao-claro"),
    );
    return;
  }

  document.body.classList.remove("vitalicio");
  modo = "assinar";
  // quem ja usa o programa nao precisa do "Testar gratis" no topo
  const topo = document.querySelector(".botao-topo");
  topo.textContent = "Ver os planos";
  topo.href = "#plano";
  delete topo.dataset.modo;
  $("saudacao-texto").textContent = quem.tipo === "assinatura"
    ? "Aqui você faz o upgrade do seu plano: escolha o novo e assine. A sua chave continua a mesma e nada do que você lançou se perde."
    : "Gostou do teste? Escolha o seu plano e assine. A sua chave continua a mesma e nada do que você lançou se perde.";
  acoes.append(
    botaoCurto(quem.tipo === "assinatura" ? "Ver os planos" : "Escolher meu plano", "#plano", "botao-primario"),
    tutoriais,
  );
  atualizarModo();
}

function botaoCurto(texto, href, classe, foraDaPagina = false) {
  const link = botaoLink(texto, href, classe, foraDaPagina);
  link.classList.remove("botao-largo", "botao-grande");
  return link;
}

function naoSouEu() {
  esquecer(armazem());
  location.href = location.pathname;
}

// ================================================================= o tour ==
function ligarTour() {
  const abas = [...document.querySelectorAll('.tour-abas [role="tab"]')];
  const imagem = $("tour-imagem");
  const tela = $("tour-tela");
  const suave = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const escolher = (aba, focar = false) => {
    for (const outra of abas) {
      const ativa = outra === aba;
      outra.setAttribute("aria-selected", String(ativa));
      outra.tabIndex = ativa ? 0 : -1;
    }
    tela.setAttribute("aria-labelledby", aba.id);
    if (focar) aba.focus();
    if (imagem.getAttribute("src") === aba.dataset.imagem) return;
    const trocar = () => {
      imagem.src = aba.dataset.imagem;
      imagem.alt = aba.dataset.alt;
      imagem.removeAttribute("data-trocando");
    };
    if (!suave) return trocar();
    imagem.dataset.trocando = "";
    setTimeout(trocar, 160);
  };

  abas.forEach((aba, indice) => {
    aba.tabIndex = indice === 0 ? 0 : -1;
    aba.addEventListener("click", () => escolher(aba));
    aba.addEventListener("keydown", (evento) => {
      const passo = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[evento.key];
      if (!passo) return;
      evento.preventDefault();
      escolher(abas[(indice + passo + abas.length) % abas.length], true);
    });
  });
  // a proxima imagem ja vem baixada: trocar de aba nao pisca em branco
  for (const aba of abas) new Image().src = aba.dataset.imagem;
}

// ================================================================== topo ===
function ligarTopo() {
  const topo = $("topo");
  const marcar = () => topo.setAttribute("data-rolou", window.scrollY > 8 ? "sim" : "nao");
  window.addEventListener("scroll", marcar, { passive: true });
  marcar();
}

iniciar();

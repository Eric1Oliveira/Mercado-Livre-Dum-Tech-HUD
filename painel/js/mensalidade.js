// A regra das telas da mensalidade (Assinantes, Planos e precos, Textos do
// site, Promocoes). Puro: sem DOM e sem rede - e o que tests/mensalidade.test.mjs
// exercita. As telas so desenham.

import { data, dinheiro } from "./formato.js";
import { modulo } from "./modulos.js";

export const SITUACAO = {
  teste:    { texto: "Testando", tom: "marca" },
  em_dia:   { texto: "Em dia", tom: "ok" },
  pendente: { texto: "Pagamento a confirmar", tom: "aviso" },
  consulta: { texto: "Só consulta", tom: "neutro" },
};

const nomes = (codigos = []) => {
  const lista = codigos.map((c) => modulo(c).nome);
  return lista.length <= 1 ? (lista[0] ?? "") : `${lista.slice(0, -1).join(", ")} e ${lista.at(-1)}`;
};

/** Igual a dumtech_chave_combinacao: ordem alfabetica, com "+"; "" = so a base. */
export function chaveCombinacao(adicionais = []) {
  return [...new Set(adicionais.map((c) => String(c).trim().toUpperCase()).filter(Boolean))].sort().join("+");
}

/** Todas as combinacoes dos adicionais, da menor para a maior (a vazia e "so a base"). */
export function todasAsCombinacoes(codigos = []) {
  const todas = [];
  for (let mascara = 0; mascara < 2 ** codigos.length; mascara++) {
    todas.push(codigos.filter((_, i) => mascara & (1 << i)));
  }
  return todas.sort((a, b) => a.length - b.length);
}

export function totalDaCombinacao(precoBase, adicionais, escolhidos) {
  const soma = escolhidos.reduce((total, codigo) =>
    total + Number(adicionais.find((a) => a.codigo === codigo)?.preco ?? 0), Number(precoBase || 0));
  return Math.round(soma * 100) / 100;
}

// ------------------------------------------------------------ o historico --
const TITULOS = {
  teste: (d) => `Começou o teste grátis${d.ate ? ` (até ${data(d.ate)})` : ""}`,
  pediu: (d) => `Pediu para assinar ${d.plano ? `o plano ${d.plano}` : "pelo monte o seu"}`
              + `${d.valor != null ? ` por ${dinheiro(d.valor)}` : ""}${d.cupom ? ` com o cupom ${d.cupom}` : ""}`,
  confirmou: (d) => `Assinatura confirmada${d.plano ? `: plano ${d.plano}` : ""}${d.valor != null ? ` por ${dinheiro(d.valor)}` : ""}`,
  ativou: (d) => `Assinatura ativada pelo painel${d.plano ? `: plano ${d.plano}` : ""}${d.valor != null ? ` por ${dinheiro(d.valor)}` : ""}`,
  descartou: () => "Pedido de assinatura descartado",
  falhou: (d) => `Cobrança falhou${d.ate ? ` (funciona até ${data(d.ate)})` : ""}`,
  em_dia: () => "Pagamento em dia",
  cancelou: (d) => `Assinatura cancelada${d.ate ? ` (funciona até ${data(d.ate)})` : ""}`,
  reabriu: () => "Assinatura reaberta",
  estendeu: (d) => `Teste estendido${d.dias ? ` em ${d.dias} dias` : ""}${d.ate ? ` (até ${data(d.ate)})` : ""}`,
  ajustou: () => "Assinatura ajustada",
};

/** { titulo, detalhe } de um evento de assinatura_eventos. */
export function descreverEvento(evento) {
  const d = evento?.detalhe ?? {};
  const titulo = TITULOS[evento?.tipo]?.(d) ?? String(evento?.tipo ?? "");
  // cancelamento feito pelo proprio cliente, no site: quem foi e o motivo que ele deu
  if (evento?.tipo === "cancelou" && d.pelo === "cliente") {
    return { titulo: `${titulo} pelo cliente, no site`, detalhe: d.motivo ? `Motivo: ${d.motivo}` : "" };
  }
  if (evento?.tipo !== "ajustou") return { titulo, detalhe: "" };
  const partes = [];
  if (d.modulos) {
    const de = d.modulos.de ?? [];
    const para = d.modulos.para ?? [];
    const entrou = para.filter((c) => !de.includes(c));
    const saiu = de.filter((c) => !para.includes(c));
    if (d.plano) partes.push(`plano ${d.plano}`);
    if (entrou.length) partes.push(`entrou ${nomes(entrou)}`);
    if (saiu.length) partes.push(`saiu ${nomes(saiu)}`);
  }
  if (d.valor) partes.push(`valor de ${d.valor.de != null ? dinheiro(d.valor.de) : "—"} para ${dinheiro(d.valor.para)}`);
  if (d.computadores) partes.push(`computadores de ${d.computadores.de} para ${d.computadores.para}`);
  if (d.ate) partes.push(`funciona até ${data(d.ate.para)}`);
  if (d.anotacoes) partes.push("anotações atualizadas");
  return { titulo, detalhe: partes.join(" · ") };
}

// ---------------------------------------------------------------- a ficha --
/**
 * O que mudou entre a linha do banco e o formulario - so isso vai para a
 * Edge Function. Plano pronto escolhido manda o plano (os modulos vem dele).
 */
export function mudancasDaFicha(antes, form) {
  const saida = {};
  if (form.plano && form.plano !== antes.plano_id) {
    saida.plano = form.plano;
  } else if (!form.plano) {
    const mesmos = [...form.modulos].sort().join() === [...(antes.modulos ?? [])].sort().join();
    if (!mesmos || antes.plano_id) saida.modulos = form.modulos;
  }
  if (form.valor !== "" && form.valor != null && Number(form.valor) !== Number(antes.valor_mensal)) {
    saida.valor = Number(form.valor);
  }
  if (Number(form.computadores) !== Number(antes.max_computadores)) saida.computadores = Number(form.computadores);
  if (form.ate && form.ate !== antes.expira_em) saida.ate = form.ate;
  if ((form.observacoes ?? "") !== (antes.observacoes ?? "")) saida.observacoes = form.observacoes;
  // modulos iguais ao que ja estava, sem plano antes: nao e mudanca
  if (saida.modulos && !antes.plano_id
      && [...saida.modulos].sort().join() === [...(antes.modulos ?? [])].sort().join()) delete saida.modulos;
  return saida;
}

// ------------------------------------------------------------- os planos --
// Desde 27/11/2026 o site vende so plano (nada de modulo avulso): a tela
// Planos e a vitrine. As regras dela moram aqui, testadas.

const hojeISO = () => new Date().toISOString().slice(0, 10);

/** Os dois interruptores do banco (ativo, visivel) num estado so: no site, so por cupom ou desligado. */
export function situacaoDoPlano(p) {
  if (!p?.ativo) return "desligado";
  return p.visivel ? "site" : "cupom";
}

/** O que gravar para cada estado. Desligar guarda o "visivel": religado, ele volta para onde estava. */
export function camposDaSituacao(situacao) {
  if (situacao === "site") return { ativo: true, visivel: true };
  if (situacao === "cupom") return { ativo: true, visivel: false };
  return { ativo: false };
}

/** A ordem do site: a posicao e, no empate, quem foi criado antes (igual a dumtech_mensalidade_publica). */
export function ordenarPlanos(planos = []) {
  return [...planos].sort((a, b) => (Number(a.ordem) || 0) - (Number(b.ordem) || 0)
    || String(a.criado_em ?? "").localeCompare(String(b.criado_em ?? "")));
}

/** Mover um plano na vitrine: a lista renumerada 1, 2, 3... e so as linhas que mudaram. */
export function moverNaVitrine(planos, id, passo) {
  const lista = ordenarPlanos(planos.filter((p) => situacaoDoPlano(p) === "site"));
  const de = lista.findIndex((p) => p.id === id);
  const para = de + passo;
  if (de < 0 || para < 0 || para >= lista.length) return [];
  [lista[de], lista[para]] = [lista[para], lista[de]];
  return lista.map((p, i) => ({ id: p.id, ordem: i + 1, antes: Number(p.ordem) }))
    .filter((m) => m.antes !== m.ordem)
    .map(({ id: plano, ordem }) => ({ id: plano, ordem }));
}

/**
 * Por o plano numa posicao da vitrine (1 = primeiro): os outros do site andam
 * para abrir a vaga. Devolve so o que muda nos outros; o plano fica com `posicao`.
 */
export function posicaoNaVitrine(planos, id, posicao) {
  const outros = ordenarPlanos(planos.filter((p) => situacaoDoPlano(p) === "site" && p.id !== id));
  const vaga = Math.min(Math.max(1, Number(posicao) || 1), outros.length + 1);
  return outros.map((p, i) => ({ id: p.id, ordem: i + 1 < vaga ? i + 1 : i + 2, antes: Number(p.ordem) }))
    .filter((m) => m.antes !== m.ordem)
    .map(({ id: plano, ordem }) => ({ id: plano, ordem }));
}

// A ordem das linhas de modulo no cartao do site (a mesma de landingpage/js/plano.js,
// modulosDaVitrine): o que mais planos tem primeiro. A previa do editor usa.
const ORDEM_DA_VITRINE = ["VENDAS", "ESTOQUE", "FINANCEIRO", "CLIENTES", "ORCAMENTOS", "AGENDA", "ORDENS"];
export function linhasDaVitrine(planos = []) {
  const conta = new Map();
  for (const p of planos) for (const c of new Set(p.modulos ?? [])) conta.set(c, (conta.get(c) ?? 0) + 1);
  const posicao = (c) => (ORDEM_DA_VITRINE.includes(c) ? ORDEM_DA_VITRINE.indexOf(c) : ORDEM_DA_VITRINE.length);
  return [...conta.keys()].sort((a, b) => conta.get(b) - conta.get(a) || posicao(a) - posicao(b) || a.localeCompare(b));
}

export const promoVigente = (p, hoje = hojeISO()) =>
  p?.promo_preco != null && p.promo_preco !== "" && Boolean(p.promo_ate) && p.promo_ate >= hoje;

/** O preco que o site cobra hoje: o da promocao, se estiver valendo. */
export const precoVigente = (p, hoje = hojeISO()) => Number(promoVigente(p, hoje) ? p.promo_preco : p.preco);

/** Quanto a promocao tira, em % inteiro (0 = nao tira nada). */
export function descontoDaPromo(preco, promo) {
  if (promo == null || promo === "" || !(Number(preco) > Number(promo))) return 0;
  return Math.round((1 - Number(promo) / Number(preco)) * 100);
}

/**
 * O "-20%" vira preco de vitrine: termina em ,90 e nunca da menos desconto que
 * o prometido. Se o ,90 passar um ponto da porcentagem (preco pequeno), fica o
 * valor exato, em centavos.
 */
export function precoComDesconto(preco, porcento) {
  const cheio = Number(preco);
  const exato = cheio * (1 - Number(porcento) / 100);
  if (!(exato > 0) || !(cheio > 0)) return 0;
  let redondo = Math.floor(exato) + 0.9;
  if (redondo > exato + 1e-9) redondo -= 1;
  if (redondo <= 0 || (exato - redondo) / cheio > 0.01) redondo = Math.floor(exato * 100) / 100;
  return Math.round(redondo * 100) / 100;
}

/** As datas de atalho da promocao ("fim do mes", "+7 dias"), sem hora. */
export function dataDaqui(hoje, { dias = 0, fimDoMes = false } = {}) {
  const [ano, mes, dia] = String(hoje).split("-").map(Number);
  const alvo = fimDoMes ? new Date(Date.UTC(ano, mes, 0)) : new Date(Date.UTC(ano, mes - 1, dia + dias));
  return alvo.toISOString().slice(0, 10);
}

/** Assinantes que pagam e receita do mes, por plano (de painel_mensalidades). "So consulta" nao conta. */
export function numerosDosPlanos(assinaturas = []) {
  const por = new Map();
  for (const a of assinaturas) {
    if (!a?.plano_id || a.tipo !== "assinatura" || a.situacao === "consulta") continue;
    const n = por.get(a.plano_id) ?? { assinantes: 0, receita: 0 };
    n.assinantes += 1;
    n.receita = Math.round((n.receita + Number(a.valor || 0)) * 100) / 100;
    por.set(a.plano_id, n);
  }
  return por;
}

const listaDeNomes = (lista) => (lista.length <= 1 ? (lista[0] ?? "")
  : `${lista.slice(0, -1).join(", ")} e ${lista.at(-1)}`);

/**
 * O que conferir na vitrine antes que o cliente veja: [{ tom: "ruim"|"aviso", texto }].
 * Lista vazia = tudo certo.
 */
export function conferirVitrine(planos = [], modulos = [], hoje = hojeISO()) {
  const site = ordenarPlanos(planos.filter((p) => situacaoDoPlano(p) === "site"));
  if (!site.length) {
    return [{ tom: "ruim", texto: "Nenhum plano no site: a página mostra só a base de segurança, com o preço da base." }];
  }
  const alertas = [];
  const destaques = site.filter((p) => p.destaque);
  if (!destaques.length) {
    alertas.push({ tom: "aviso", texto: "Nenhum plano recomendado. O selo ajuda quem está em dúvida a decidir." });
  } else if (destaques.length > 1) {
    alertas.push({ tom: "aviso", texto: `${destaques.length} planos com o selo Recomendado (${listaDeNomes(destaques.map((p) => p.nome))}). Ele ajuda mais em um só.` });
  }

  const conjunto = (p) => new Set(p.modulos ?? []);
  const chave = (p) => [...conjunto(p)].sort().join("+");
  for (let i = 0; i < site.length; i++) {
    for (let j = i + 1; j < site.length; j++) {
      const [a, b] = [site[i], site[j]];
      if (chave(a) === chave(b)) {
        alertas.push({ tom: "aviso", texto: `${a.nome} e ${b.nome} têm os mesmos módulos: o visitante não vê diferença entre eles.` });
        continue;
      }
      // a escada de precos: quem tem tudo do outro (e mais) nao pode custar menos
      for (const [maior, menor] of [[a, b], [b, a]]) {
        const tudo = [...conjunto(menor)].every((c) => conjunto(maior).has(c));
        if (tudo && precoVigente(maior, hoje) <= precoVigente(menor, hoje)) {
          const igual = precoVigente(maior, hoje) === precoVigente(menor, hoje);
          alertas.push({ tom: "aviso",
            texto: `${maior.nome} tem tudo do ${menor.nome} e mais, mas custa ${igual ? "o mesmo" : "menos"}.` });
        }
      }
    }
  }

  for (const p of planos.filter((plano) => plano.ativo)) {
    if (p.promo_preco == null || p.promo_preco === "" || !p.promo_ate) continue;
    if (p.promo_ate < hoje) {
      alertas.push({ tom: "aviso", texto: `A promoção do ${p.nome} acabou em ${data(p.promo_ate)}. O site já voltou ao preço normal: limpe ou renove.` });
    } else if (p.promo_ate <= dataDaqui(hoje, { dias: 3 })) {
      alertas.push({ tom: "aviso", texto: `A promoção do ${p.nome} acaba em ${data(p.promo_ate)}.` });
    }
  }

  const vendidos = new Set(site.flatMap((p) => p.modulos ?? []));
  const fora = modulos.filter((m) => m.papel !== "fora" && !vendidos.has(m.codigo)).map((m) => modulo(m.codigo).nome);
  if (fora.length) {
    alertas.push({ tom: "aviso", texto: `${listaDeNomes(fora)} não ${fora.length === 1 ? "está" : "estão"} em nenhum plano do site: ninguém consegue assinar com ${fora.length === 1 ? "ele" : "eles"}.` });
  }
  const semDescricao = site.filter((p) => !String(p.descricao ?? "").trim()).map((p) => p.nome);
  if (semDescricao.length) {
    alertas.push({ tom: "aviso", texto: `${listaDeNomes(semDescricao)} sem a frase de para quem é: o cartão do site fica só com o nome.` });
  }
  return alertas;
}

export function problemaDoPlano(p) {
  if (!String(p.nome ?? "").trim()) return "Dê um nome ao plano.";
  if (!p.modulos?.length) return "Marque ao menos um módulo.";
  if (!(Number(p.preco) >= 0) || p.preco === "" || p.preco == null) return "Confira o preço do mês.";
  if (p.promo_preco != null && p.promo_preco !== "") {
    if (!p.promo_ate) return "Diga até quando vale a promoção.";
    if (!(Number(p.promo_preco) < Number(p.preco))) return "O preço promocional precisa ser menor que o normal.";
  }
  return "";
}

// ------------------------------------------------------------- promocoes --
export function situacaoDoAviso(aviso, hoje = new Date().toISOString().slice(0, 10)) {
  if (!aviso.ativo) return "desligado";
  if (aviso.inicio > hoje) return "programado";
  if (aviso.fim && aviso.fim < hoje) return "encerrado";
  return "no_ar";
}

export function problemaDoAviso(a) {
  if (!String(a.texto ?? "").trim()) return "Escreva o texto da faixa.";
  if (String(a.texto).length > 160) return "O texto da faixa passou de 160 letras.";
  if (a.link && !/^(https:\/\/\S+|#[a-z0-9-]+)$/.test(a.link)) {
    return "O link precisa começar com https:// (ou ser #plano, para levar ao plano na própria página).";
  }
  if (a.fim && a.inicio && a.fim < a.inicio) return "O fim não pode vir antes do início.";
  return "";
}

export function problemaDoCupom(c) {
  if (!/^[A-Z0-9_-]{3,32}$/.test(String(c.codigo ?? "").trim().toUpperCase())) {
    return "O código do cupom precisa ter de 3 a 32 letras, números ou traço.";
  }
  if (!c.plano_id) return "Escolha o plano que o cupom libera.";
  return "";
}

export function linkDoCupom(loja, codigo) {
  return `${String(loja).replace(/\/+$/, "")}/?cupom=${String(codigo).trim().toUpperCase()}#plano`;
}

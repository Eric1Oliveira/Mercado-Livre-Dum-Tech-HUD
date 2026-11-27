// Planos e precos: a vitrine do site, editada aqui e valendo na hora.
//
//   * a vitrine: os planos lado a lado, na ordem do site, com o selo, quem
//     assina cada um e quanto entra; mover, recomendar, duplicar e editar dali;
//   * a conferencia: o que o visitante veria de estranho (escada de preco
//     invertida, dois planos iguais, promocao vencida, modulo que nenhum plano tem);
//   * o editor: o cartao do site ao vivo enquanto se digita, desconto em um
//     clique, datas de atalho e onde o plano fica na escada de precos;
//   * a cobranca automatica pelo Mercado Pago, teste, carencia e computadores;
//   * o preco por modulo (avancado): desde 27/11/2026 o site nao vende modulo
//     avulso; ele vale para a venda pelo painel e para quem ja assinava assim.
// O preco cobrado e sempre o que esta aqui: o site so mostra, e o servidor
// cria a assinatura no Mercado Pago com o valor calculado no banco. Quem ja
// assina continua no valor combinado.

import { apagar, atualizar, funcao, inserir, ler, um } from "../api.js";
import { data, dinheiro, numero } from "../formato.js";
import {
  camposDaSituacao, conferirVitrine, dataDaqui, descontoDaPromo, linhasDaVitrine, moverNaVitrine, numerosDosPlanos,
  ordenarPlanos, posicaoNaVitrine, precoComDesconto, precoVigente, problemaDoPlano, promoVigente, situacaoDoPlano,
} from "../mensalidade.js";
import { MODULOS, modulo } from "../modulos.js";
import { abrirGaveta, fecharGaveta, recarregar } from "../painel.js";
import { agir, cartao, confirmar, el, icone, pilula, pilulaModulo, recado, tabela, tile, vazio } from "../ui.js";

const FALTA_MIGRATION =
  "Rode a migration 20261104120000_controle_mensalidade.sql no Supabase (npx supabase db push) para ver esta tela.";
const hoje = () => new Date().toISOString().slice(0, 10);
const SITUACOES = [
  ["site", "No site", "Aparece para todo mundo"],
  ["cupom", "Só por cupom", "Escondido; um cupom libera"],
  ["desligado", "Desligado", "Ninguém assina; quem já assina continua"],
];
const TIQUE = "M5 12.5l4.2 4.2L19 7";
const TRACO = "M7.5 12h9";
const ESTRELA = "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z";

export async function planos(alvo) {
  const [config, modulos, prontos, mp, assinaturas, cupons] = await Promise.all([
    um("mensalidade_config").catch(() => null),
    ler("mensalidade_modulos", { ordem: "ordem.asc" }).catch(() => null),
    ler("mensalidade_planos", { ordem: "ordem.asc" }).catch(() => null),
    funcao("mensalidade/admin", { acao: "mp_status" }).catch(() => ({ status: 0, dados: {} })),
    ler("painel_mensalidades", { select: "plano_id,tipo,situacao,valor" }).catch(() => []),
    ler("mensalidade_cupons", { select: "codigo,plano_id,ativo" }).catch(() => []),
  ]);
  const ctx = {
    modulos: modulos ?? [],
    todos: ordenarPlanos(prontos ?? []),
    numeros: numerosDosPlanos(assinaturas ?? []),
    cupons: cupons ?? [],
  };
  const cabeca = el("div", { classe: "pagina-cabeca" }, [
    el("div", {}, [
      el("h1", { texto: "Planos e preços" }),
      el("p", { texto: "A vitrine do site: só planos, sem módulo avulso. Mudou aqui, o site mostra na hora e o cartão " +
                       "é cobrado pelo valor daqui. Quem já assina continua no valor combinado." }),
    ]),
    el("div", { classe: "ferramentas" }, [
      el("a", { classe: "botao botao-fantasma", href: "/#plano", target: "_blank", rel: "noopener",
                texto: "Ver no site", title: "Abre a página de planos numa aba nova" }),
      el("button", { classe: "botao botao-primario", texto: "Novo plano", onclick: () => editarPlano(null, ctx) }),
    ]),
  ]);
  if (!config || !modulos || !prontos) {
    alvo.append(cabeca, cartao("", vazio("O banco ainda não tem os planos", FALTA_MIGRATION)));
    return;
  }

  alvo.append(
    cabeca,
    regua(ctx),
    cartao("Vitrine do site", vitrine(ctx),
           el("span", { classe: "dica", texto: "Na ordem em que o visitante vê. Clique num plano para editar." })),
    conferencia(ctx),
    foraDaVitrine(ctx),
    cartao("Cobrança automática (Mercado Pago)", cobrancaAutomatica(config, mp)),
    cartao("Teste, carência e computadores", prazos(config)),
    cartao("Preço por módulo (avançado)", baseEAdicionais(config, modulos)),
  );
}

const campo = (rotulo, entrada, dica = "") => el("label", { classe: "campo" }, [
  el("span", { texto: rotulo }), entrada, dica ? el("small", { classe: "dica", texto: dica }) : null,
]);
/** Campos empilhados com respiro (o .corpo do cartao nao separa um do outro). */
const pilha = (filhos) => el("div", { estilo: "display:grid;gap:14px" }, filhos);
const noSite = (ctx) => ctx.todos.filter((p) => situacaoDoPlano(p) === "site");
const numerosDe = (ctx, id) => ctx.numeros.get(id) ?? { assinantes: 0, receita: 0 };
const cuponsDe = (ctx, id) => ctx.cupons.filter((c) => c.plano_id === id);
const contagem = (n, um_, varios) => `${numero(n)} ${n === 1 ? um_ : varios}`;

// --------------------------------------------------------------- a regua ---
function regua(ctx) {
  const site = noSite(ctx);
  let assinantes = 0;
  let receita = 0;
  for (const n of ctx.numeros.values()) {
    assinantes += n.assinantes;
    receita += n.receita;
  }
  const menor = site.length ? Math.min(...site.map((p) => precoVigente(p))) : null;
  return el("div", { classe: "tiles" }, [
    tile("No site", contagem(site.length, "plano", "planos"), menor === null ? "nenhum à venda" : `a partir de ${dinheiro(menor)}`),
    tile("Assinantes em planos", numero(assinantes), "pagando em dia ou a confirmar"),
    tile("Receita dos planos", dinheiro(receita), "por mês"),
    tile("Ticket médio", assinantes ? dinheiro(receita / assinantes) : "—", "por assinante"),
  ]);
}

// -------------------------------------------------------------- a vitrine ---
function vitrine(ctx) {
  const site = noSite(ctx);
  const grade = el("div", { classe: "vitrine-grade" });
  site.forEach((p, indice) => grade.append(cartaoDaVitrine(p, indice, site, ctx)));
  grade.append(el("button", { type: "button", classe: "vitrine-novo", onclick: () => editarPlano(null, ctx) }, [
    icone("M12 5v14 M5 12h14", 22),
    el("strong", { texto: "Novo plano" }),
    el("span", { texto: site.length ? "Do zero, ou use Duplicar num plano ao lado" : "O site está sem plano: crie o primeiro" }),
  ]));
  return grade;
}

function cartaoDaVitrine(p, indice, site, ctx) {
  const n = numerosDe(ctx, p.id);
  const agir_ = (fazer) => (evento) => {
    evento.stopPropagation();
    fazer(evento.currentTarget);
  };
  return el("article", {
    classe: "vitrine-plano", "data-destaque": p.destaque ? "sim" : null,
    title: "Clique para editar", onclick: () => editarPlano(p, ctx),
  }, [
    el("div", { classe: "vitrine-topo" }, [
      el("span", { classe: "vitrine-posicao", texto: `${indice + 1}º no site` }),
      p.destaque ? pilula("Recomendado", "marca") : null,
      promoVigente(p) ? pilula(`−${descontoDaPromo(p.preco, p.promo_preco)}% até ${data(p.promo_ate)}`, "ok") : null,
    ]),
    el("h3", { classe: "vitrine-nome", texto: p.nome }),
    el("p", { classe: "vitrine-descricao", texto: p.descricao || "Sem a frase de para quem é." }),
    precoCurto(p),
    el("div", { classe: "modulos-lista" }, p.modulos.map((c) => pilulaModulo(c))),
    el("dl", { classe: "vitrine-numeros" }, [
      numeroDaVitrine("Assinantes", numero(n.assinantes)),
      numeroDaVitrine("Por mês", dinheiro(n.receita)),
      numeroDaVitrine("Cupons", numero(cuponsDe(ctx, p.id).length)),
    ]),
    el("div", { classe: "vitrine-acoes" }, [
      botaoIcone("Mover para a esquerda", "M15 6l-6 6 6 6", agir_((b) => reordenar(b, ctx, p.id, -1)), indice === 0),
      botaoIcone("Mover para a direita", "M9 6l6 6-6 6", agir_((b) => reordenar(b, ctx, p.id, 1)), indice === site.length - 1),
      botaoIcone(p.destaque ? "Tirar o selo Recomendado" : "Recomendar (o selo sai do plano que tinha)", ESTRELA,
                 agir_((b) => recomendar(b, ctx, p)), false, p.destaque),
      el("span", { classe: "vitrine-acoes-espaco" }),
      el("button", { type: "button", classe: "botao botao-fantasma botao-mini", texto: "Duplicar",
                     onclick: agir_(() => editarPlano(copia(p, ctx), ctx)) }),
      el("button", { type: "button", classe: "botao botao-primario botao-mini", texto: "Editar",
                     onclick: agir_(() => editarPlano(p, ctx)) }),
    ]),
  ]);
}

const numeroDaVitrine = (rotulo, valor) => el("div", {}, [el("dt", { texto: rotulo }), el("dd", { texto: valor })]);

function precoCurto(p) {
  const promo = promoVigente(p);
  return el("p", { classe: "vitrine-preco" }, [
    el("strong", { texto: dinheiro(promo ? p.promo_preco : p.preco) }),
    el("span", { texto: "/mês" }),
    promo ? el("s", { texto: dinheiro(p.preco) }) : null,
  ]);
}

function botaoIcone(rotulo, desenho, aoClicar, desligado = false, ligado = false) {
  return el("button", {
    type: "button", classe: "botao-icone", title: rotulo, "aria-label": rotulo,
    "aria-pressed": ligado ? "true" : null, disabled: desligado, onclick: aoClicar,
  }, [icone(desenho, 16)]);
}

/** Uma copia para virar plano novo: sem id, sem selo, no fim da vitrine. */
function copia(p, ctx) {
  const { id: _id, criado_em: _c, atualizado_em: _a, link: _l, promo_link: _pl, ...resto } = p;
  return { ...resto, nome: `${p.nome} (cópia)`.slice(0, 60), destaque: false, ordem: noSite(ctx).length + 1 };
}

function reordenar(botao, ctx, id, passo) {
  const mudancas = moverNaVitrine(ctx.todos, id, passo);
  if (!mudancas.length) return;
  agir(botao, async () => {
    for (const m of mudancas) await atualizar("mensalidade_planos", { id: `eq.${m.id}` }, { ordem: m.ordem });
    await recarregar();
  }, { feito: "Ordem trocada. O site já mostra assim.", erro: "Não deu para trocar a ordem." });
}

function recomendar(botao, ctx, p) {
  agir(botao, async () => {
    if (p.destaque) {
      await atualizar("mensalidade_planos", { id: `eq.${p.id}` }, { destaque: false });
    } else {
      for (const outro of ctx.todos.filter((o) => o.destaque && o.id !== p.id)) {
        await atualizar("mensalidade_planos", { id: `eq.${outro.id}` }, { destaque: false });
      }
      await atualizar("mensalidade_planos", { id: `eq.${p.id}` }, { destaque: true });
    }
    await recarregar();
  }, { feito: p.destaque ? `${p.nome} sem o selo.` : `${p.nome} agora é o recomendado.`, erro: "Não deu para mudar o selo." });
}

// ---------------------------------------------------------- a conferencia ---
function conferencia(ctx) {
  const alertas = conferirVitrine(ctx.todos, ctx.modulos);
  const site = noSite(ctx);
  const corpo = alertas.length
    ? el("ul", { classe: "conferencia" }, alertas.map((a) => el("li", { "data-tom": a.tom }, [a.texto])))
    : el("p", { classe: "conferencia-ok",
                texto: `Tudo certo: ${contagem(site.length, "plano", "planos")} no site, um recomendado, a escada de preços em ordem e todo módulo em algum plano.` });
  return cartao(alertas.length ? `Conferência da vitrine · ${contagem(alertas.length, "ponto", "pontos")}` : "Conferência da vitrine", corpo);
}

// -------------------------------------------------------- fora da vitrine ---
function foraDaVitrine(ctx) {
  const fora = ctx.todos.filter((p) => situacaoDoPlano(p) !== "site");
  if (!fora.length) return null;
  return cartao("Fora da vitrine", tabela(
    ["Plano", "Situação", { texto: "Preço por mês", numero: true }, "Cupons", "Assinantes", ""],
    fora,
    (p) => [
      el("div", {}, [el("strong", { texto: p.nome }), el("div", { classe: "acoes-linha", estilo: "margin-top:4px;gap:4px" },
        p.modulos.map((c) => pilulaModulo(c)))]),
      situacaoDoPlano(p) === "cupom" ? pilula("Só por cupom", "marca") : pilula("Desligado", "neutro"),
      el("div", {}, [dinheiro(precoVigente(p)),
                     promoVigente(p) ? el("div", { classe: "sub-linha", texto: `de ${dinheiro(p.preco)}` }) : null]),
      cuponsDe(ctx, p.id).map((c) => c.codigo).join(", ") || "—",
      numero(numerosDe(ctx, p.id).assinantes),
      el("button", { type: "button", classe: "botao botao-fantasma botao-mini", texto: "Editar",
                     onclick: (e) => { e.stopPropagation(); editarPlano(p, ctx); } }),
    ],
    { aoClicar: (p) => editarPlano(p, ctx) },
  ));
}

// ---------------------------------------------------------------- o editor ---
function editarPlano(plano, ctx) {
  const novo = !plano?.id;
  const site = noSite(ctx);
  const base = plano ?? { nome: "", descricao: "", modulos: [], preco: "", destaque: false, visivel: true, ativo: true,
                          ordem: site.length + 1, promo_preco: null, promo_rotulo: "", promo_ate: null };
  const estado = {
    nome: base.nome ?? "", descricao: base.descricao ?? "", modulos: [...(base.modulos ?? [])],
    preco: base.preco ?? "", destaque: Boolean(base.destaque), situacao: situacaoDoPlano(base),
    promo_preco: base.promo_preco ?? null, promo_rotulo: base.promo_rotulo ?? "", promo_ate: base.promo_ate ?? null,
  };
  const naVitrineAntes = !novo && situacaoDoPlano(base) === "site";
  const posicaoAtual = naVitrineAntes ? site.findIndex((p) => p.id === base.id) + 1 : site.length + 1;
  const vendaveis = ctx.modulos.filter((m) => m.papel !== "fora");
  const atualizarTudo = () => { desenharPrevia(); desenharAjudas(); };

  // ---- o plano
  const nome = el("input", { maxlength: "60", placeholder: "Ex.: DUMTech Start", value: estado.nome });
  const descricao = el("textarea", { maxlength: "240", rows: "2", placeholder: "Uma frase: para quem é este plano" });
  descricao.value = estado.descricao;
  const contaNome = el("small", { classe: "dica contador" });
  const contaDescricao = el("small", { classe: "dica contador" });
  nome.addEventListener("input", () => { estado.nome = nome.value; atualizarTudo(); });
  descricao.addEventListener("input", () => { estado.descricao = descricao.value; atualizarTudo(); });

  // ---- os modulos: botoes que ligam e desligam
  const botoesModulo = vendaveis.map((m) => {
    const info = modulo(m.codigo);
    const botao = el("button", { type: "button", classe: "modulo-escolha", estilo: `--cor:${info.cor}`,
                                 "aria-pressed": String(estado.modulos.includes(m.codigo)) }, [
      el("span", { classe: "modulo-escolha-icone" }, [icone(info.icone, 15)]),
      el("span", { texto: info.nome }),
      el("span", { classe: "modulo-escolha-marca" }, [icone(TIQUE, 14)]),
    ]);
    botao.addEventListener("click", () => {
      estado.modulos = estado.modulos.includes(m.codigo)
        ? estado.modulos.filter((c) => c !== m.codigo) : [...estado.modulos, m.codigo];
      marcarModulos();
    });
    return { codigo: m.codigo, botao };
  });
  const marcarModulos = () => {
    for (const { codigo, botao } of botoesModulo) botao.setAttribute("aria-pressed", String(estado.modulos.includes(codigo)));
    atualizarTudo();
  };
  const copiarDe = el("select", { classe: "copiar-de", "aria-label": "Copiar os módulos de outro plano" }, [
    el("option", { value: "", texto: "Copiar de outro plano…" }),
    ...ctx.todos.filter((p) => p.id !== base.id).map((p) => el("option", { value: p.id, texto: p.nome })),
  ]);
  copiarDe.addEventListener("change", () => {
    const outro = ctx.todos.find((p) => p.id === copiarDe.value);
    if (outro) estado.modulos = outro.modulos.filter((c) => vendaveis.some((m) => m.codigo === c));
    copiarDe.value = "";
    marcarModulos();
  });

  // ---- o preco
  const comCentavos = (valor) => (valor === "" || valor == null ? "" : Number(valor).toFixed(2));
  const preco = el("input", { type: "number", min: "0", step: "0.01", inputmode: "decimal",
                              value: comCentavos(estado.preco), placeholder: "0,00" });
  preco.addEventListener("input", () => { estado.preco = preco.value === "" ? "" : Number(preco.value); atualizarTudo(); });
  const ajudaPreco = el("div", { classe: "editor-ajuda" });

  // ---- a promocao
  const promoPreco = el("input", { type: "number", min: "0", step: "0.01", inputmode: "decimal",
                                   value: comCentavos(estado.promo_preco), placeholder: "vazio = sem promoção" });
  const promoAte = el("input", { type: "date", value: estado.promo_ate ?? "" });
  const promoRotulo = el("input", { maxlength: "40", placeholder: "Ex.: Black Friday", value: estado.promo_rotulo });
  const lerPromo = () => {
    estado.promo_preco = promoPreco.value === "" ? null : Number(promoPreco.value);
    estado.promo_ate = promoAte.value || null;
    estado.promo_rotulo = promoRotulo.value;
    atualizarTudo();
  };
  for (const entrada of [promoPreco, promoAte, promoRotulo]) entrada.addEventListener("input", lerPromo);
  const atalhoPorcento = (porcento) => el("button", { type: "button", classe: "atalho", texto: `−${porcento}%`,
    onclick: () => {
      if (!(Number(estado.preco) > 0)) return recado("Coloque o preço normal primeiro.", "erro");
      promoPreco.value = precoComDesconto(estado.preco, porcento).toFixed(2);
      if (!promoAte.value) promoAte.value = dataDaqui(hoje(), { fimDoMes: true });
      lerPromo();
    } });
  const atalhoData = (texto, opcoes) => el("button", { type: "button", classe: "atalho", texto,
    onclick: () => { promoAte.value = dataDaqui(hoje(), opcoes); lerPromo(); } });
  const limparPromo = el("button", { type: "button", classe: "botao botao-fantasma botao-mini", texto: "Tirar a promoção",
    onclick: () => { promoPreco.value = ""; promoAte.value = ""; promoRotulo.value = ""; lerPromo(); } });
  const ajudaPromo = el("div", { classe: "editor-ajuda" });

  // ---- na vitrine
  const segmentos = SITUACOES.map(([valor, rotulo, explica]) => {
    const botao = el("button", { type: "button", role: "radio", "aria-checked": String(estado.situacao === valor) }, [
      el("strong", { texto: rotulo }), el("span", { texto: explica }),
    ]);
    botao.addEventListener("click", () => {
      estado.situacao = valor;
      for (const outro of segmentos) outro.setAttribute("aria-checked", String(outro === botao));
      posicao.disabled = valor !== "site";
      atualizarTudo();
    });
    return botao;
  });
  const destaque = el("input", { type: "checkbox", checked: estado.destaque });
  destaque.addEventListener("change", () => { estado.destaque = destaque.checked; atualizarTudo(); });
  const vagas = (naVitrineAntes ? site.length : site.length + 1);
  const posicao = el("select", { disabled: estado.situacao !== "site" },
    Array.from({ length: vagas }, (_, i) => el("option", { value: String(i + 1), selected: i + 1 === posicaoAtual,
      texto: i === 0 ? "1º (o primeiro)" : `${i + 1}º${i + 1 === vagas ? " (o último)" : ""}` })));
  posicao.addEventListener("change", atualizarTudo);

  // ---- a previa ao vivo e a escada
  const previa = el("div", { classe: "editor-previa-cartao" });
  const escada = el("ol", { classe: "editor-escada" });
  function desenharPrevia() {
    const outros = site.filter((p) => p.id !== base.id);
    const linhas = linhasDaVitrine([...outros, { modulos: estado.modulos }]);
    previa.replaceChildren(previaDoCartao(estado, linhas));
    // a escada: os planos do site por preco, com este no lugar dele
    const comEste = estado.situacao === "site"
      ? [...outros, { id: "este", nome: estado.nome || "Este plano", modulos: estado.modulos, ...precoDoEstado(estado) }]
      : outros;
    escada.replaceChildren(...[...comEste].sort((a, b) => precoVigente(a) - precoVigente(b)).map((p) =>
      el("li", { "data-este": p.id === "este" ? "sim" : null }, [
        el("span", { classe: "editor-escada-nome", texto: p.nome }),
        el("span", { classe: "editor-escada-modulos", texto: contagem(new Set(p.modulos).size, "módulo", "módulos") }),
        el("strong", { texto: Number.isFinite(precoVigente(p)) ? dinheiro(precoVigente(p)) : "—" }),
      ])));
    if (estado.situacao !== "site") {
      escada.append(el("li", { classe: "editor-escada-fora",
        texto: estado.situacao === "cupom" ? "Este plano não aparece: só um cupom libera." : "Este plano está desligado." }));
    }
  }
  function desenharAjudas() {
    contaNome.textContent = `${nome.value.length}/60`;
    contaDescricao.textContent = `${descricao.value.length}/240`;
    const valor = Number(estado.preco);
    const qtd = new Set(estado.modulos).size;
    const vizinhos = site.filter((p) => p.id !== base.id).sort((a, b) => precoVigente(a) - precoVigente(b));
    const abaixo = vizinhos.filter((p) => precoVigente(p) < valor).at(-1);
    const acima = vizinhos.find((p) => precoVigente(p) > valor);
    const partes = [];
    if (valor > 0) {
      partes.push(`${dinheiro(valor / 30)} por dia`);
      if (qtd) partes.push(`${dinheiro(valor / qtd)} por módulo`);
    }
    const comparar = (outro, lado) => {
      const diferenca = Math.abs(valor - precoVigente(outro));
      const modulos = qtd - new Set(outro.modulos).size;
      const mods = modulos === 0 ? "os mesmos módulos" : `${Math.abs(modulos)} ${Math.abs(modulos) === 1 ? "módulo" : "módulos"} a ${modulos > 0 ? "mais" : "menos"}`;
      return `${dinheiro(diferenca)} ${lado} do ${outro.nome}, com ${mods}`;
    };
    ajudaPreco.replaceChildren(...[
      partes.length ? el("p", { texto: partes.join(" · ") }) : el("p", { texto: "O preço do mês, sem promoção." }),
      valor > 0 && abaixo ? el("p", { texto: comparar(abaixo, "acima") }) : null,
      valor > 0 && acima ? el("p", { texto: comparar(acima, "abaixo") }) : null,
    ].filter(Boolean));
    const pct = descontoDaPromo(estado.preco, estado.promo_preco);
    const vigente = promoVigente(estado);
    ajudaPromo.replaceChildren(estado.promo_preco == null
      ? el("p", { texto: "Sem promoção: o site mostra só o preço normal." })
      : el("p", { "data-tom": vigente && pct ? "ok" : "aviso", texto: !pct
          ? "O preço promocional precisa ser menor que o normal."
          : !estado.promo_ate ? "Falta a data: até quando vale?"
          : !vigente ? `Essa data já passou: o site mostra o preço normal.`
          : `O site mostra “de ${dinheiro(estado.preco)} por ${dinheiro(estado.promo_preco)}” (−${pct}%) até ${data(estado.promo_ate)}. Quem assinar na promoção continua pagando ${dinheiro(estado.promo_preco)}.` }));
  }

  // ---- salvar, duplicar, excluir
  const dadosParaGravar = () => ({
    nome: estado.nome.trim(), descricao: estado.descricao.trim(), modulos: [...new Set(estado.modulos)],
    preco: estado.preco === "" ? "" : Number(estado.preco), destaque: estado.destaque,
    promo_preco: estado.promo_preco, promo_rotulo: estado.promo_rotulo.trim(), promo_ate: estado.promo_ate,
    ...camposDaSituacao(estado.situacao),
    ...(estado.situacao === "site" ? { ordem: Number(posicao.value) } : {}),
  });
  const salvar = (e) => {
    const dados = dadosParaGravar();
    const problema = problemaDoPlano(dados);
    if (problema) return recado(problema, "erro");
    agir(e.target, async () => {
      // a vaga na vitrine: os outros andam antes, para nunca haver dois na mesma posicao
      if (estado.situacao === "site") {
        for (const m of posicaoNaVitrine(ctx.todos, base.id ?? "novo", dados.ordem)) {
          await atualizar("mensalidade_planos", { id: `eq.${m.id}` }, { ordem: m.ordem });
        }
      }
      if (novo) await inserir("mensalidade_planos", dados);
      else await atualizar("mensalidade_planos", { id: `eq.${base.id}` }, dados);
      // um recomendado so: o selo sai de quem tinha
      if (dados.destaque) {
        for (const outro of ctx.todos.filter((o) => o.destaque && o.id !== base.id)) {
          await atualizar("mensalidade_planos", { id: `eq.${outro.id}` }, { destaque: false });
        }
      }
      fecharGaveta();
      await recarregar();
    }, { feito: novo ? "Plano criado. O site já mostra." : "Plano salvo. O site já mostra.", erro: "Não deu para salvar." });
  };
  const excluir = (e) => {
    const cupons = cuponsDe(ctx, base.id);
    if (cupons.length) {
      return recado(`O ${base.nome} tem ${contagem(cupons.length, "cupom", "cupons")} (${cupons.map((c) => c.codigo).join(", ")}). ` +
                    "Desligue o plano em vez de excluir, ou apague os cupons antes.", "erro");
    }
    const { assinantes } = numerosDe(ctx, base.id);
    if (!confirmar(`Excluir o plano ${base.nome}?` +
        (assinantes ? ` ${contagem(assinantes, "pessoa assina", "pessoas assinam")}: continuam com os módulos e o valor de hoje.` : "") +
        "\n\nPara só tirar do site, use “Só por cupom” ou “Desligado”.")) return;
    agir(e.target, async () => {
      await apagar("mensalidade_planos", { id: `eq.${base.id}` }, { conferir: true });
      fecharGaveta();
      await recarregar();
    }, { feito: "Plano excluído.", erro: "Não deu para excluir." });
  };

  const { assinantes, receita } = numerosDe(ctx, base.id);
  const cupons = novo ? [] : cuponsDe(ctx, base.id);
  const formulario = el("div", { classe: "editor-form" }, [
    !novo && (assinantes || cupons.length) ? el("p", { classe: "editor-aviso", texto:
      [assinantes ? `${contagem(assinantes, "pessoa assina", "pessoas assinam")} este plano (${dinheiro(receita)} por mês). Mudar o preço não muda o delas.` : "",
       cupons.length ? `${contagem(cupons.length, "cupom libera", "cupons liberam")} este plano: ${cupons.map((c) => c.codigo).join(", ")}.` : ""]
        .filter(Boolean).join(" ") }) : null,
    cartao("O plano", pilha([
      el("label", { classe: "campo" }, [el("span", { texto: "Nome" }), nome, contaNome]),
      el("label", { classe: "campo" }, [el("span", { texto: "Para quem é" }), descricao, contaDescricao]),
    ])),
    cartao("Módulos", pilha([
      el("div", { classe: "modulos-escolhas" }, botoesModulo.map((b) => b.botao)),
      el("div", { classe: "acoes-linha" }, [
        el("button", { type: "button", classe: "atalho", texto: "Todos",
                       onclick: () => { estado.modulos = vendaveis.map((m) => m.codigo); marcarModulos(); } }),
        el("button", { type: "button", classe: "atalho", texto: "Nenhum",
                       onclick: () => { estado.modulos = []; marcarModulos(); } }),
        ctx.todos.some((p) => p.id !== base.id) ? el("span", { classe: "ferramentas" }, [copiarDe]) : null,
      ]),
    ])),
    cartao("Preço por mês", pilha([
      el("div", { classe: "editor-preco" }, [el("span", { texto: "R$" }), preco, el("span", { texto: "/mês" })]),
      ajudaPreco,
    ])),
    cartao("Promoção (de/por)", pilha([
      el("div", { classe: "acoes-linha" }, [el("span", { classe: "dica", texto: "Desconto rápido:" }),
        ...[10, 15, 20, 25, 30].map(atalhoPorcento), el("span", { classe: "vitrine-acoes-espaco" }), limparPromo]),
      el("div", { classe: "linha-campos" }, [campo("Preço promocional (R$)", promoPreco), campo("Até", promoAte)]),
      el("div", { classe: "acoes-linha" }, [el("span", { classe: "dica", texto: "Até:" }),
        atalhoData("Fim do mês", { fimDoMes: true }), atalhoData("+7 dias", { dias: 7 }),
        atalhoData("+15 dias", { dias: 15 }), atalhoData("+30 dias", { dias: 30 })]),
      el("div", { classe: "linha-campos" }, [campo("Rótulo", promoRotulo, "Aparece no cartão: “Black Friday, até 30/11”"),
        el("div")]),
      ajudaPromo,
    ])),
    cartao("Na vitrine", pilha([
      el("div", { classe: "segmentado", role: "radiogroup", "aria-label": "Onde o plano aparece" }, segmentos),
      el("div", { classe: "linha-campos" }, [
        campo("Posição no site", posicao, "Os outros andam para abrir a vaga."),
        el("label", { classe: "campo editor-caixa" }, [destaque,
          el("span", { texto: "Recomendado: o cartão escuro com o selo (sai do plano que tinha)" })]),
      ]),
    ])),
    el("div", { classe: "acoes-linha editor-acoes" }, [
      el("button", { classe: "botao botao-primario", texto: novo ? "Criar plano" : "Salvar", onclick: salvar }),
      novo ? null : el("button", { classe: "botao botao-fantasma", texto: "Duplicar",
                                   onclick: () => editarPlano(copia({ ...base, ...dadosParaGravar() }, ctx), ctx) }),
      el("button", { classe: "botao botao-fantasma", texto: "Cancelar", onclick: fecharGaveta }),
      el("span", { classe: "vitrine-acoes-espaco" }),
      novo ? null : el("button", { classe: "botao botao-perigo", texto: "Excluir", onclick: excluir }),
    ]),
  ]);

  const lado = el("aside", { classe: "editor-previa" }, [
    el("p", { classe: "editor-rotulo", texto: "Como fica no site" }),
    previa,
    el("p", { classe: "editor-rotulo", texto: "Na escada de preços" }),
    escada,
    el("a", { classe: "botao botao-fantasma botao-mini", href: "/#plano", target: "_blank", rel: "noopener",
              texto: "Abrir o site numa aba nova" }),
  ]);

  atualizarTudo();
  abrirGaveta({
    acima: novo ? "Novo plano" : "Plano",
    titulo: novo ? (plano ? "Duplicar plano" : "Criar plano") : base.nome,
    conteudo: el("div", { classe: "editor-plano" }, [formulario, lado]),
    larga: true,
  });
  (novo ? nome : null)?.focus();
}

/** O preco do formulario no formato do banco (para a escada e a previa). */
const precoDoEstado = (estado) => ({
  preco: Number(estado.preco) || 0, promo_preco: estado.promo_preco, promo_ate: estado.promo_ate,
});

/** O cartao do site, desenhado com o que esta no formulario (o mesmo desenho de landingpage/js/app.js). */
function previaDoCartao(estado, linhas) {
  const { preco: cheio } = precoDoEstado(estado);
  const promo = promoVigente(estado) && descontoDaPromo(cheio, estado.promo_preco) > 0;
  const valor = promo ? Number(estado.promo_preco) : cheio;
  const [inteiro, centavos] = valor.toFixed(2).split(".");
  const tem = new Set(estado.modulos);
  const pct = descontoDaPromo(cheio, estado.promo_preco);
  return el("article", { classe: "previa-plano", "data-destaque": estado.destaque ? "sim" : null,
                         "data-fora": estado.situacao === "site" ? null : "sim" }, [
    el("div", { classe: "previa-selos" }, [
      estado.destaque ? el("span", { classe: "previa-selo", "data-tom": "destaque", texto: "Recomendado" }) : null,
      el("span", { classe: "previa-selo", "data-tom": "conta", texto: Object.keys(MODULOS).every((c) => tem.has(c))
        ? `Todos os ${tem.size} módulos` : contagem(tem.size, "módulo", "módulos") }),
      promo ? el("span", { classe: "previa-selo", "data-tom": "promo", texto: `−${pct}%` }) : null,
    ]),
    el("h4", { classe: "previa-nome", texto: estado.nome || "Nome do plano" }),
    el("p", { classe: "previa-descricao", texto: estado.descricao || "A frase de para quem é aparece aqui." }),
    el("p", { classe: "previa-preco" }, [
      el("span", { classe: "previa-moeda", texto: "R$" }),
      el("span", { classe: "previa-inteiro", texto: Number(inteiro).toLocaleString("pt-BR") }),
      el("span", { classe: "previa-centavos", texto: `,${centavos}` }),
      el("span", { classe: "previa-mes", texto: "/mês" }),
    ]),
    promo ? el("p", { classe: "previa-de", texto: `de ${dinheiro(cheio)} · ${estado.promo_rotulo || "Promoção"}, até ${data(estado.promo_ate).slice(0, 5)}` }) : null,
    el("span", { classe: "previa-botao", texto: "Assinar este plano" }),
    el("ul", { classe: "previa-lista" }, linhas.map((codigo) => {
      const info = modulo(codigo);
      const inclui = tem.has(codigo);
      return el("li", { "data-tem": inclui ? "sim" : "nao", estilo: `--cor:${info.cor}` }, [
        el("span", { classe: "previa-icone" }, [icone(info.icone, 13)]),
        el("span", { texto: info.nome }),
        el("span", { classe: "previa-sinal" }, [icone(inclui ? TIQUE : TRACO, 14)]),
      ]);
    })),
    estado.situacao === "site" ? null
      : el("p", { classe: "previa-fora", texto: estado.situacao === "cupom" ? "Só aparece para quem tem o cupom" : "Desligado: não aparece" }),
  ]);
}

// ------------------------------------------------ cobranca automatica ---
function cobrancaAutomatica(config, { status, dados } = {}) {
  const ligada = config.cobranca_automatica === true;
  const publicada = status === 200 && dados?.ok;
  const conectado = publicada && dados.configurado === true;
  const linha = (rotulo, ok, sim, nao) => el("div", { classe: "acoes-linha", estilo: "justify-content:space-between" },
    [el("span", { texto: rotulo }), pilula(ok ? sim : nao, ok ? "ok" : "aviso")]);

  const situacao = publicada
    ? pilha([
      linha("Conta do Mercado Pago", conectado, `${dados.conta}${dados.teste ? " · modo teste" : ""}`, "não conectada"),
      linha("Avisos do Mercado Pago (pagou, falhou, cancelou)", dados.webhook, "recebendo", "falta a assinatura secreta"),
      linha("Rotina diária (conferência e lembretes)", dados.rotina, "configurada", "falta o segredo"),
    ])
    : el("p", { classe: "dica",
      texto: "A função mensalidade ainda não foi publicada com o Mercado Pago (npx supabase functions deploy mensalidade)." });

  const alternar = (e) => {
    if (!ligada && !conectado
        && !confirmar("O Mercado Pago ainda não aparece conectado. Ligar assim faz o site oferecer o cartão, " +
                      "mas a assinatura não vai funcionar até a conta ser conectada.\n\nLigar mesmo assim?")) return;
    if (ligada && !confirmar("Desligar a cobrança automática? O site volta a oferecer o WhatsApp para assinar. " +
                             "Quem já assina no cartão continua sendo cobrado normalmente.")) return;
    agir(e.target, async () => {
      await atualizar("mensalidade_config", { id: "eq.true" }, { cobranca_automatica: !ligada });
      await recarregar();
    }, { feito: ligada ? "Cobrança automática desligada." : "Cobrança automática ligada. O site já oferece o cartão.",
         erro: "Não deu para mudar (a migration do Mercado Pago já foi aplicada?)." });
  };

  return pilha([
    el("div", { classe: "acoes-linha", estilo: "justify-content:space-between" }, [
      el("div", {}, [
        el("strong", { texto: ligada ? "Ligada: o site vende com cartão" : "Desligada: o site oferece o WhatsApp" }),
        el("div", { classe: "sub-linha", texto: ligada
          ? "Quem assina coloca o cartão no site. Confirmação, cobrança do mês, falha e cancelamento se resolvem sozinhos."
          : "Ligue depois de conectar o Mercado Pago e testar uma assinatura no modo teste." }),
      ]),
      el("button", { classe: ligada ? "botao botao-fantasma" : "botao botao-primario",
                     texto: ligada ? "Desligar" : "Ligar cobrança automática", onclick: alternar }),
    ]),
    situacao,
  ]);
}

// ------------------------------------------------ preco por modulo ------
// O antigo "Plano base e adicionais". O site nao vende mais modulo avulso
// (27/11/2026), mas estes valores continuam valendo: na venda pelo painel
// (Novo cliente > modulos montados), para quem assinou o monte o seu antes, e
// como a base de seguranca que o site mostra se ficar sem plano nenhum.
// "Fora da mensalidade" tira o modulo dos planos.
function baseEAdicionais(config, modulos) {
  const precoBase = el("input", { type: "number", min: "0", step: "0.01", value: config.preco_base });
  const linhas = modulos.map((m) => {
    const papel = el("select", {}, [["base", "Base"], ["adicional", "Adicional"], ["fora", "Fora da mensalidade"]]
      .map(([v, t]) => el("option", { value: v, texto: t, selected: m.papel === v })));
    const preco = el("input", { type: "number", min: "0", step: "0.01", value: m.preco, estilo: "max-width:120px" });
    const venda = el("input", { type: "checkbox", checked: m.a_venda });
    const ajustar = () => {
      preco.disabled = papel.value !== "adicional";
      venda.disabled = papel.value !== "adicional";
    };
    papel.addEventListener("change", ajustar);
    ajustar();
    return { m, papel, preco, venda };
  });

  const salvar = (e) => {
    if (!linhas.some((l) => l.papel.value === "base")) return recado("A base precisa de ao menos um módulo.", "erro");
    if (!(Number(precoBase.value) >= 0)) return recado("Confira o preço da base.", "erro");
    agir(e.target, async () => {
      for (const l of linhas) {
        const dados = { papel: l.papel.value, preco: Number(l.preco.value || 0), a_venda: l.venda.checked };
        if (dados.papel !== l.m.papel || dados.preco !== Number(l.m.preco) || dados.a_venda !== l.m.a_venda) {
          await atualizar("mensalidade_modulos", { codigo: `eq.${l.m.codigo}` }, dados);
        }
      }
      if (Number(precoBase.value) !== Number(config.preco_base)) {
        await atualizar("mensalidade_config", { id: "eq.true" }, { preco_base: Number(precoBase.value) });
      }
      await recarregar();
    }, { feito: "Salvo.", erro: "Não deu para salvar." });
  };

  const corpo = el("div", {}, [
    el("p", { classe: "dica", estilo: "margin:0 0 12px",
      texto: "O site não vende mais módulo avulso: aqui ficam os valores da venda pelo painel (Novo cliente, módulos " +
             "montados), de quem assinou o monte o seu antes e da base que o site mostra se ficar sem plano nenhum. " +
             "“Fora da mensalidade” tira o módulo dos planos." }),
    el("div", { classe: "linha-campos" }, [campo("Preço da base por mês (R$)", precoBase), el("div")]),
    tabela(
      ["Módulo", "Papel", { texto: "Preço por mês", numero: true }, "Na venda avulsa"],
      linhas,
      (l) => [pilulaModulo(l.m.codigo), l.papel, l.preco, l.venda],
    ),
    el("div", { classe: "acoes-linha", estilo: "margin-top:14px" }, [
      el("button", { classe: "botao botao-primario", texto: "Salvar preços por módulo", onclick: salvar }),
    ]),
  ]);
  return el("details", { classe: "avancado" }, [
    el("summary", { texto: "Ver e editar (base, adicionais e quem fica fora da mensalidade)" }), corpo]);
}

// ---------------------------------------------- teste, carencia, pcs ------
function prazos(config) {
  const teste = el("input", { type: "number", min: "1", max: "60", step: "1", value: config.dias_teste });
  const carencia = el("input", { type: "number", min: "0", max: "60", step: "1", value: config.dias_carencia });
  const computadores = el("input", { type: "number", min: "1", max: "50", step: "1", value: config.computadores });
  const salvar = (e) => agir(e.target, async () => {
    await atualizar("mensalidade_config", { id: "eq.true" }, {
      dias_teste: Number(teste.value), dias_carencia: Number(carencia.value), computadores: Number(computadores.value),
    });
    await recarregar();
  }, { feito: "Salvo. Vale para os próximos testes e cobranças.", erro: "Não deu para salvar (confira os números)." });
  return pilha([
    el("div", { classe: "linha-campos" }, [
      campo("Dias de teste grátis", teste), campo("Dias de carência quando a cobrança falha", carencia)]),
    el("div", { classe: "linha-campos" }, [
      campo("Computadores por licença", computadores, "Vale para os novos testes, e é o número que o site mostra."),
      el("div"),
    ]),
    el("div", { classe: "acoes-linha", estilo: "margin-top:14px" }, [
      el("button", { classe: "botao botao-primario", texto: "Salvar", onclick: salvar }),
    ]),
  ]);
}

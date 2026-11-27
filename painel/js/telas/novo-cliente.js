// Novo cliente: quem fechou fora do site (Mercado Livre, WhatsApp, telefone,
// balcão). Cadastra, gera a chave e abre "Enviar a chave".
//
// O banco já sabia fazer tudo: dumtech_venda_manual cadastra, emite a chave e
// registra a venda no histórico. A mensal nasce em teste e vira assinatura na
// hora pela função mensalidade (ativar), o mesmo botão da ficha. Vitalícia
// nunca passa pela mensalidade.
//
// Só cria cliente novo: se o e-mail já é de alguém, manda para a ficha dele
// (vender de novo para quem já tem chave mudaria o tipo da licença dele).

import { funcao, ler, rpc, um } from "../api.js";
import { dinheiro } from "../formato.js";
import { modulo } from "../modulos.js";
import { abrirGaveta, fecharGaveta, recarregar } from "../painel.js";
import { agir, cartao, el, limpar, pilulaModulo, recado } from "../ui.js";
import { campo, enviarChave, ficha, traduzirErro } from "./comercial.js";

const DIAS_DE_TESTE = 7;

/** A data local daqui a `dias`, como o input date entende. */
function daquiA(dias) {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Quanto custa por mês um conjunto montado à mão: a base + cada adicional. */
const valorMontado = (config, modulosMensal, codigos) =>
  Number(config?.preco_base || 0) + modulosMensal
    .filter((m) => m.papel === "adicional" && codigos.includes(m.codigo))
    .reduce((soma, m) => soma + Number(m.preco || 0), 0);

/**
 * `cliente`: a linha de painel_clientes de quem já está cadastrado e ainda não
 * tem licença (vem da ficha). Sem ele, cadastra uma pessoa nova.
 */
export async function novoCliente({ cliente = null } = {}) {
  const destino = abrirGaveta({
    acima: "Novo cliente",
    titulo: cliente ? (cliente.nome || cliente.email) : "Venda fora do site",
  });
  const [produtos, planosTodos, modulosMensal, config] = await Promise.all([
    ler("produtos", { ordem: "codigo.asc", fresco: true }),
    ler("mensalidade_planos", { ordem: "ordem.asc", fresco: true }).catch(() => []),
    ler("mensalidade_modulos", { ordem: "ordem.asc" }).catch(() => []),
    um("mensalidade_config").catch(() => null),
  ]);
  const planos = planosTodos.filter((p) => p.ativo);
  const ordem = new Map(modulosMensal.map((m, i) => [m.codigo, i]));
  const aVenda = produtos.filter((p) => p.ativo)
    .sort((a, b) => (ordem.get(a.codigo) ?? 99) - (ordem.get(b.codigo) ?? 99));

  // ------------------------------------------------------------ quem é
  const canal = el("select", {}, [
    el("option", { value: "mercadolivre", texto: "Mercado Livre" }),
    el("option", { value: "manual", texto: "WhatsApp, telefone ou balcão" }),
  ]);
  const referencia = el("input", { type: "text", maxlength: "60", placeholder: "Ex.: 2000012345678" });
  const nome = el("input", { type: "text", maxlength: "120", placeholder: "Nome que aparece na venda" });
  const email = el("input", { type: "email", maxlength: "160", placeholder: "opcional" });
  const whatsapp = el("input", { type: "tel", maxlength: "40", placeholder: "opcional" });

  // ------------------------------------------------------- o que leva
  const tipo = el("select", {}, [
    el("option", { value: "mensal", texto: "Assinatura mensal" }),
    el("option", { value: "vitalicia", texto: "Vitalícia (pagou uma vez)" }),
    el("option", { value: "teste", texto: `Teste grátis de ${DIAS_DE_TESTE} dias` }),
  ]);
  const plano = el("select", {}, [
    ...planos.map((p) => el("option", { value: p.id, texto: `${p.nome} · ${dinheiro(p.preco)}/mês` })),
    el("option", { value: "", texto: "Montar com os módulos (abaixo)" }),
  ]);
  const caixas = aVenda.map((p) => {
    const caixa = el("input", { type: "checkbox", value: p.codigo });
    return { caixa, no: el("label", { classe: "marcador" }, [caixa, pilulaModulo(p.codigo)]) };
  });
  const quadroModulos = el("div", { classe: "acoes-linha", estilo: "gap:8px 14px" }, caixas.map((c) => c.no));
  const valor = el("input", { type: "number", min: "0", step: "0.01", placeholder: "0,00" });
  const computadores = el("input", { type: "number", min: "1", max: "50", step: "1", value: "1" });

  const campoReferencia = campo("Número da venda no Mercado Livre", referencia, "Fica no histórico do cliente.");
  const campoPlano = campo("Plano", plano);
  const campoModulos = el("div", { classe: "campo" }, [el("span", { texto: "Módulos" }), quadroModulos]);
  const rotuloValor = el("span", {});
  const dicaValor = el("small", { classe: "dica" });
  const campoValor = el("label", { classe: "campo" }, [rotuloValor, valor, dicaValor]);
  const aviso = el("div", { classe: "aviso", role: "status" });

  const marcados = () => caixas.filter((c) => c.caixa.checked).map((c) => c.caixa.value);
  const planoEscolhido = () => planos.find((p) => p.id === plano.value) || null;
  const usaPlano = () => tipo.value !== "vitalicia" && Boolean(planoEscolhido());

  // o valor de referência: o preço do plano, ou a base + os adicionais marcados
  const sugestao = () => {
    if (tipo.value === "mensal") {
      const p = planoEscolhido();
      return p ? Number(p.preco) : valorMontado(config, modulosMensal, marcados());
    }
    return null;
  };

  const ajustar = () => {
    campoReferencia.hidden = canal.value !== "mercadolivre";
    campoPlano.hidden = tipo.value === "vitalicia" || !planos.length;
    campoModulos.hidden = usaPlano();
    campoValor.hidden = tipo.value === "teste";
    rotuloValor.textContent = tipo.value === "mensal" ? "Valor por mês (R$)" : "Valor recebido (R$)";
    const s = sugestao();
    valor.placeholder = s != null ? s.toFixed(2).replace(".", ",") : "0,00";
    dicaValor.textContent = tipo.value === "mensal"
      ? `Vazio = ${dinheiro(s || 0)} por mês. A chave renova sozinha; você marca quando o pagamento falhar.`
      : "No Mercado Livre, o que você recebeu. Fica só no histórico.";
  };
  [canal, tipo, plano].forEach((s) => s.addEventListener("change", ajustar));
  caixas.forEach((c) => c.caixa.addEventListener("change", ajustar));
  if (!planos.length) plano.value = "";
  ajustar();

  const quem = cliente
    ? [el("p", { classe: "zona-texto", texto: `${cliente.nome || cliente.email} já está cadastrado. A chave sai no nome dele.` })]
    : [
        campo("Nome do cliente", nome),
        el("div", { classe: "dados" }, [
          campo("WhatsApp", whatsapp),
          campo("E-mail", email, "No Mercado Livre, deixe vazio: liga sozinho quando ele ativar o Hub."),
        ]),
      ];

  const botaoGerar = el("button", {
    type: "button", classe: "botao botao-primario", texto: "Cadastrar e gerar a chave",
    onclick: (e) => gerar(e.currentTarget),
  });

  limpar(destino).append(cartao("", [
    campo("Onde fechou", canal),
    campoReferencia,
    ...quem,
    campo("O que ele leva", tipo),
    campoPlano,
    campoModulos,
    el("div", { classe: "dados" }, [campoValor, campo("Computadores", computadores)]),
    aviso,
    el("div", { classe: "acoes-linha", estilo: "margin-top:14px" }, [
      botaoGerar,
      el("button", { type: "button", classe: "botao botao-fantasma", texto: "Cancelar", onclick: fecharGaveta }),
    ]),
  ]));
  if (!cliente) nome.focus();

  // ------------------------------------------------------------- gerar
  async function gerar(botao) {
    limpar(aviso);
    const nomeLimpo = nome.value.trim();
    const emailLimpo = email.value.trim().toLowerCase();
    const p = usaPlano() ? planoEscolhido() : null;
    const codigos = p ? p.modulos : marcados();
    const digitado = valor.value === "" ? null : Number(valor.value);
    const maquinas = Number(computadores.value);

    if (!cliente && !nomeLimpo) return recado("Informe o nome do cliente.", "erro");
    if (emailLimpo && !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(emailLimpo)) return recado("Confira o e-mail.", "erro");
    if (!codigos.length) return recado("Escolha o plano ou marque ao menos um módulo.", "erro");
    if (digitado !== null && (!Number.isFinite(digitado) || digitado < 0)) return recado("Confira o valor.", "erro");
    if (!Number.isInteger(maquinas) || maquinas < 1 || maquinas > 50) return recado("Computadores: de 1 a 50.", "erro");

    await agir(botao, async () => {
      // e-mail de quem já é cliente: a venda iria para a chave dele
      if (!cliente && emailLimpo) {
        const jaExiste = await um("painel_clientes", { filtros: { email: `ilike.${emailLimpo}` }, fresco: true });
        if (jaExiste) {
          aviso.dataset.tom = "erro";
          aviso.append(
            `Esse e-mail já é de ${jaExiste.nome || jaExiste.email}. Para vender para ele, use a ficha. `,
            el("button", { type: "button", classe: "botao botao-fantasma botao-mini", texto: "Abrir a ficha",
                           onclick: () => ficha(jaExiste) }),
          );
          return;
        }
      }

      const mensal = tipo.value === "mensal";
      let venda;
      try {
        venda = await rpc("dumtech_venda_manual", {
          p_nome: cliente ? (cliente.nome || "") : nomeLimpo,
          p_email: cliente ? "" : emailLimpo,
          p_telefone: cliente ? "" : whatsapp.value.trim(),
          p_produtos: codigos,
          p_canal: canal.value,
          p_referencia: canal.value === "mercadolivre" ? referencia.value.trim() : "",
          p_total: tipo.value === "teste" ? 0 : (digitado ?? sugestao()),
          p_tipo: tipo.value === "vitalicia" ? "vitalicia" : "teste",
          p_expira_em: tipo.value === "vitalicia" ? null : daquiA(DIAS_DE_TESTE),
          p_max_computadores: maquinas,
          p_cliente_id: cliente?.cliente_id || null,
        });
      } catch (erro) {
        throw traduzirErro(erro);
      }

      // a mensal nasce em teste e vira assinatura agora (a chave já existe)
      let ativou = !mensal;
      if (mensal) {
        const { dados } = await funcao("mensalidade/admin", {
          acao: "ativar", licenca: venda.licenca_id, avisar: false,
          ...(p ? { plano: p.id } : { modulos: codigos }),
          ...(digitado !== null ? { valor: digitado } : {}),
        });
        ativou = Boolean(dados?.ok);
      }

      await recarregar();
      if (ativou) {
        recado(`${venda.nome} cadastrado. Chave: ${venda.chave}`, "ok");
      } else {
        recado(`A chave ${venda.chave} saiu, mas a assinatura ficou como teste de ${DIAS_DE_TESTE} dias. ` +
               "Abra a ficha e clique em Ativar assinatura.", "aviso");
      }
      enviarChave(venda.licenca_id, {
        reserva: { nome: venda.nome, email: venda.email, telefone: venda.telefone, chave: venda.chave,
                   modulos: codigos.map((c) => modulo(c).nome) },
        canal: canal.value === "mercadolivre" ? "mercadolivre" : "direto",
        tentarEmail: canal.value !== "mercadolivre" && Boolean(venda.email),
      });
    }, { feito: "", erro: "Não consegui gerar a chave." });
  }
}

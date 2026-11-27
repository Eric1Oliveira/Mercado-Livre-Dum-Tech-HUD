// A etapa do cartao (js/cartao.js): quando ela aparece e o que ela diz.
import test from "node:test";
import assert from "node:assert/strict";

import { readFileSync } from "node:fs";

import { mensagemDoCartao, nonceDaPolitica, podeUsarCartao, textoDoInicio } from "../js/cartao.js";

const CHAVE_TESTE = "TEST-1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d";
const CHAVE_PRODUCAO = "APP_USR-1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d";

test("o cartao so aparece com a cobranca automatica ligada, chave publica e pedido", () => {
  const resposta = { pedido: "33333333-3333-3333-3333-333333333333", segredo: "a".repeat(43) };
  assert.equal(podeUsarCartao({ automatica: true }, CHAVE_TESTE, resposta), true);
  assert.equal(podeUsarCartao({ automatica: true }, CHAVE_PRODUCAO, resposta), true);
  assert.equal(podeUsarCartao({ automatica: false }, CHAVE_PRODUCAO, resposta), false, "cobranca desligada");
  assert.equal(podeUsarCartao({ automatica: true }, "", resposta), false, "sem chave publica");
  assert.equal(podeUsarCartao({ automatica: true }, "qualquer-coisa", resposta), false, "chave torta");
  assert.equal(podeUsarCartao({ automatica: true }, CHAVE_PRODUCAO, { pedido: null, segredo: null }), false, "sem pedido");
});

test("cada resposta do servidor vira uma frase de gente", () => {
  assert.match(mensagemDoCartao({ ok: false, erro: "indisponivel" }), /WhatsApp/);
  assert.match(mensagemDoCartao({ ok: false, erro: "temporario" }), /instantes/);
  assert.equal(mensagemDoCartao({ ok: false, erro: "cartao", mensagem: "O cartão não tem limite." }), "O cartão não tem limite.");
  assert.match(mensagemDoCartao({ ok: false }), /Não deu certo/);
  assert.match(mensagemDoCartao(null), /conexão/);
});

test("a data da primeira cobranca, so quando o teste ainda corre", () => {
  assert.match(textoDoInicio("2026-11-11"), /11\/11\/2026/);
  assert.equal(textoDoInicio(null), "");
  assert.equal(textoDoInicio("torto"), "");
});

test("o script antifraude do Mercado Pago roda pelo nonce da pagina (sem unsafe-inline)", () => {
  assert.equal(nonceDaPolitica("script-src 'self' 'nonce-abc_DEF-123' https://x"), "abc_DEF-123");
  assert.equal(nonceDaPolitica("script-src 'self'"), "");
  assert.equal(nonceDaPolitica(""), "");
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? "";
  const scripts = /script-src ([^;]*)/.exec(csp)?.[1] ?? "";
  assert.ok(nonceDaPolitica(scripts).length >= 16, "a pagina precisa de um nonce forte no script-src");
  assert.doesNotMatch(scripts, /unsafe-inline|sha256-/, "nada de liberar script inline geral nem hash que muda");
});

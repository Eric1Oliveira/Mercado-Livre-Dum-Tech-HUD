// node --test landingpage/tests/assinatura.test.mjs
//
// A pagina de cancelar a assinatura: so as partes puras (a tela e do navegador).

import test from "node:test";
import assert from "node:assert/strict";

globalThis.location ??= { search: "" };  // config.js le ?api= da barra
const { codigoDaURL, dataCurta, dinheiro, montarMotivo } = await import("../js/assinatura.js");

test("o codigo do link: so o formato que o servidor gera", () => {
  const codigo = "c".repeat(43);
  assert.equal(codigoDaURL(`?c=${codigo}`), codigo);
  assert.equal(codigoDaURL(`?x=1&c=${codigo}`), codigo);
  assert.equal(codigoDaURL("?c=curto"), "");
  assert.equal(codigoDaURL(`?c=${"c".repeat(40)}<script>`), "");
  assert.equal(codigoDaURL(""), "");
});

test("o motivo junta a opcao e o que a pessoa escreveu, sem passar do tamanho", () => {
  assert.equal(montarMotivo("Ficou caro para mim", "  agora nao da "), "Ficou caro para mim - agora nao da");
  assert.equal(montarMotivo("", "so o texto"), "so o texto");
  assert.equal(montarMotivo("Outro motivo", ""), "Outro motivo");
  assert.equal(montarMotivo("", ""), "");
  assert.equal(montarMotivo("x", "y".repeat(900)).length, 500);
});

test("data e valor como a pessoa le", () => {
  assert.equal(dataCurta("2026-12-04"), "04/12/2026");
  assert.equal(dataCurta(null), "");
  assert.match(dinheiro(59.9), /R\$\s?59,90 por mês/);
  assert.equal(dinheiro(null), "", "teste gratis sem valor: a linha some");
  assert.equal(dinheiro(0), "");
});

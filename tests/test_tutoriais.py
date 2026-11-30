"""Os tutoriais em video (Hub 1.14): a pagina so abre para cliente, entao o link leva o codigo.

O mesmo codigo de 15 minutos do "Upgrade de plano": quem tem licenca se
identifica pela chave e pelo computador ja ativado. Sem codigo, o link sai
limpo (a pagina mostra o convite para quem o navegador nao conhece).
"""

from __future__ import annotations

import os
import unittest
from unittest import mock

from dumtech.core import loja

SITE = "https://dumtechsolution.com"


class TutoriaisTestCase(unittest.TestCase):
    def setUp(self) -> None:
        patch = mock.patch.dict(os.environ, {loja.ENV_URL: SITE})
        patch.start()
        self.addCleanup(patch.stop)

    def test_o_link_leva_o_codigo_de_cliente(self) -> None:
        self.assertEqual(loja.url_tutoriais("abc123"), f"{SITE}/passo-a-passo/?t=abc123")

    def test_sem_codigo_o_link_sai_limpo(self) -> None:
        self.assertEqual(loja.url_tutoriais(), f"{SITE}/passo-a-passo/")

    def test_cancelar_assinatura_abre_a_pagina_do_site(self) -> None:
        """Hub 1.15.1: o botao da tela Licenca leva a pagina onde o cliente cancela sozinho."""
        self.assertEqual(loja.url_assinatura(), f"{SITE}/assinatura/")

    def test_quem_tem_licenca_pede_o_codigo_pela_chave(self) -> None:
        cliente = mock.Mock()
        cliente.rpc.return_value = {"ok": True, "token": "t0k"}
        servico = loja.LojaService(client=cliente)
        licenca = mock.Mock(ativa=True, key="DUM-AAAA-BBBB", machine="PC-1")
        self.assertEqual(servico.link_tutoriais(licenca), f"{SITE}/passo-a-passo/?t=t0k")
        funcao, parametros = cliente.rpc.call_args.args
        self.assertEqual(funcao, loja.FUNCAO_TOKEN)
        self.assertEqual((parametros["p_chave"], parametros["p_maquina"]), ("DUM-AAAA-BBBB", "PC-1"))

    def test_servidor_fora_abre_sem_codigo(self) -> None:
        cliente = mock.Mock()
        cliente.rpc.side_effect = loja.SupabaseError("fora do ar")
        servico = loja.LojaService(client=cliente)
        self.assertEqual(servico.link_tutoriais(mock.Mock(ativa=True, key="K", machine="M")),
                         f"{SITE}/passo-a-passo/")


if __name__ == "__main__":
    unittest.main()

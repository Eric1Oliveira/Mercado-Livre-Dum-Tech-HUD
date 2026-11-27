"""Fechar o caixa: o que a tela diz tem que ser o que o fechamento grava.

Cliente contava a gaveta, digitava o valor certo e a janela seguia dizendo
"faltando" o valor inteiro - o aviso so mudava depois de sair do campo. E o
esperado da janela era o da ultima vez que a tela Caixa carregou: dinheiro de
OS ou do Financeiro que entrou depois nao aparecia, mas entrava na conta gravada.
"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from PySide6.QtCore import Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

from dumtech.apps.vendas.database import open_database
from dumtech.apps.vendas.models import ItemVenda, Pagamento, Venda
from dumtech.apps.vendas.pedidos import abrir_destino
from dumtech.apps.vendas.repository import VendasRepository
from dumtech.apps.vendas.ui import caixa_view
from dumtech.apps.vendas.ui.caixa_dialogs import FecharCaixaDialog

_app: QApplication | None = None


def setUpModule() -> None:
    global _app
    _app = QApplication.instance() or QApplication([])


class FecharCaixaTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.caminho = Path(tempfile.mkdtemp()) / "vendas.db"
        self.db = open_database(self.caminho)
        self.repo = VendasRepository(self.db)
        self.repo.abrir_caixa(150.0)
        venda = Venda(itens=[ItemVenda(descricao="Item", quantidade=1, valor_unitario=50.0)])
        self.repo.finalizar(venda, [Pagamento(forma="Dinheiro", valor=50.0, recebido=200.0)])
        self.janelas: list[FecharCaixaDialog] = []

    def tearDown(self) -> None:
        # o campo de dinheiro agenda o "selecionar tudo" ao ganhar foco: a
        # janela fecha aqui, com a fila vazia, e nao some no meio do teste seguinte
        for janela in self.janelas:
            janela.close()
            QApplication.processEvents()
            janela.deleteLater()
        QApplication.processEvents()
        self.db.close()

    def _abrir(self) -> FecharCaixaDialog:
        dialogo = FecharCaixaDialog(self.repo, self.repo.conferencia())
        self.janelas.append(dialogo)
        dialogo.show()
        return dialogo

    def _digitar(self, dialogo: FecharCaixaDialog, texto: str) -> None:
        dialogo.contado.setFocus()
        dialogo.contado.selectAll()
        QTest.keyClicks(dialogo.contado.lineEdit(), texto)

    def test_aviso_acompanha_o_valor_enquanto_digita(self) -> None:
        dialogo = self._abrir()
        self._digitar(dialogo, "200")
        self.assertIn("confere", dialogo._nota.text())

        self._digitar(dialogo, "1.234,50")
        self.assertIn("sobrando R$ 1.034,50", dialogo._nota.text())

    def test_o_que_a_janela_diz_e_o_que_fica_gravado(self) -> None:
        dialogo = self._abrir()
        self._digitar(dialogo, "200")
        self.assertIn("confere", dialogo._nota.text())
        QTest.mouseClick(dialogo.botao_salvar, Qt.MouseButton.LeftButton)

        fechado = self.repo.listar_caixas()[0]
        self.assertFalse(fechado.aberto)
        self.assertEqual(fechado.contado, 200.0)
        self.assertEqual(fechado.diferenca, 0.0)

    def test_fechar_usa_o_esperado_de_agora(self) -> None:
        tela = caixa_view.CaixaView(self.repo)
        self.assertEqual(tela.conferencia.esperado, 200.0)
        # OS paga em dinheiro na entrega, com a tela Caixa parada na frente
        ponte = abrir_destino(self.caminho)
        self.assertTrue(ponte.entrada(60.0, "Ordem OS-1", "OS-2026-0001"))
        ponte.close()

        vistos = []

        class Espiao:
            def __init__(self, _repo, conferencia, *_args, **_kwargs) -> None:
                vistos.append(conferencia.esperado)

            def exec(self) -> int:
                return 0

        with mock.patch.object(caixa_view, "FecharCaixaDialog", Espiao):
            tela._abrir_ou_fechar()
        self.assertEqual(vistos, [260.0])


if __name__ == "__main__":
    unittest.main()

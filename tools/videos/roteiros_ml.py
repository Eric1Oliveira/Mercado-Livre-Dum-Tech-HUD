"""O video do anuncio no Mercado Livre (Clips): Vendas, Estoque, Financeiro e Clientes.

Regras do Clips (Mercado Livre): em pe 9:16, de 10 a 60 segundos, um produto
por video, sem preco, sem link e sem nada da pagina do Mercado Livre. O
gravador monta o quadro em pe com zoom (VIDEO_VERTICAL) e nao desenha legenda:
aqui nao tem d.dizer. Quem mostra em que modulo o video esta e a fileira de
modulos em cima, que acende o da vez.

Como uma aula: cada modulo comeca com a tela toda, o cursor vai ate o que importa
e a camera desliza junto, fechando o zoom no item (ou no que `d.mostrar` pedir).
Nada pisca nem entra seco: a camera e uma mola suave, e a tela que troca entra numa
fusao. Parada, a borda nunca corta letra (camera.py). O ritmo e calmo de
proposito: da para ler cada tela; o total fica abaixo de 60 s.

    .venv\\Scripts\\python tools\\videos\\gravar.py --loja ml
    -> build\\videos\\mercado-livre\\pequena-empresa.mp4
"""

from __future__ import annotations

from PySide6.QtCore import Qt
from PySide6.QtWidgets import QAbstractItemView, QLabel, QWidget

from gravador import cartao_vertical
from roteiros import MODULOS, CelularDeMentira  # noqa: F401

ANUNCIO = [  # a ordem da fileira: a do video
    ("vendas", "Vendas"), ("estoque", "Estoque"), ("financeiro", "Financeiro"), ("clientes", "Clientes"),
]
FILEIRA = [(chave, nome, *MODULOS[chave]) for chave, nome in ANUNCIO]


def _modulo(d, chave: str, aba_do_hub: str, aba: str = "", espera: int = 1300):
    """Troca de modulo como quem ensina: a camera abre ate a tela toda, o cursor vai ate o
    modulo no Hub e clica (e a aba dele, se precisar), a tela nova entra numa fusao e aparece
    inteira um instante - o zoom no item vem no proximo gesto do roteiro."""
    yield from d.tela_toda(espera=450)
    d.g.destaque = chave   # a fileira de cima acende o modulo da vez
    yield from d.clicar(d.botao(aba_do_hub, indice=0), espera=espera if not aba else 750, zoom=False, fundir=True)
    if aba:
        yield from d.clicar(d.botao(aba, indice=-1), espera=espera, zoom=False, fundir=True)


def _rotulo_com(d, trecho: str) -> QLabel:
    """O texto visivel que contem `trecho` (a mensagem de venda concluida, por exemplo)."""
    for rotulo in d.g.janela.findChildren(QLabel):
        if rotulo.isVisible() and trecho.lower() in rotulo.text().lower():
            return rotulo
    raise LookupError(f"texto com {trecho!r} nao encontrado\n{d.o_que_tem()}")


def _cartao_de(rotulo: QWidget) -> QWidget:
    """O cartao (StatCard) que tem este rotulo: o titulo e o valor aparecem juntos."""
    w = rotulo
    while w is not None and type(w).__name__ != "StatCard":
        w = w.parentWidget()
    return w or rotulo


def pequena_empresa(d, hub):
    d.calma = 1.4
    d.g.modulos_topo = FILEIRA
    yield from d.cartao(cartao_vertical(FILEIRA, 2.0, sair=False), 2.0)
    yield from d.tela_toda(espera=1200)   # o Inicio inteiro: o sistema de cara

    # ---------------------------------------------------------------- vendas
    yield from _modulo(d, "vendas", "Vendas", espera=1100)
    produto = d.por_dica("Bipe o codigo de barras")
    yield from d.digitar(produto, "7896000100015", por_segundo=20, espera=450)
    yield from d.tecla(produto, Qt.Key.Key_Return, 800)
    yield from d.clicar(d.botao("Adicionar"), espera=1200)
    yield from d.digitar(produto, "Café", por_segundo=7, espera=300)
    lista = d.g.janela.findChild(QAbstractItemView, "BuscaCatalogo")
    if lista is not None and lista.isVisible():   # a sugestao do estoque, inteira
        yield from d.mostrar(produto, lista, espera=800)
    yield from d.clicar_sugestao(0, espera=800)
    yield from d.clicar(d.botao("Adicionar"), espera=1300)
    yield from d.clicar(d.botao("Receber  (F12)"), espera=1300)
    dialogo = d.dialogo()
    yield from d.digitar(dialogo.recebido, "50,00", por_segundo=8, espera=1000)
    yield from d.clicar(dialogo.botao_lancar, espera=1300)
    yield from d.clicar(dialogo.botao_receber, espera=200)
    if d.tem_dialogo():  # comprovante / pergunta final
        yield 900
        yield from d.fechar_dialogo()
    # venda concluida: o troco e o recebimento ja lancado no Financeiro
    yield from d.mostrar(_rotulo_com(d, "troco"), espera=2300)

    # --------------------------------------------------------------- estoque
    yield from _modulo(d, "estoque", "Estoque", "Produtos", espera=1100)
    busca = d.por_dica("Pesquisar por codigo")
    yield from d.digitar(busca, "café", por_segundo=7, espera=500)
    yield from d.mostrar(busca, d.linha_da_tabela("Café torrado"), espera=2300)

    # ------------------------------------------------------------ financeiro
    yield from _modulo(d, "financeiro", "Financeiro", "Visão geral", espera=1400)   # o painel inteiro
    yield from d.mostrar(_cartao_de(d.rotulo("Saldo disponível")), _cartao_de(d.rotulo("A receber (30 dias)")),
                         espera=2600)

    # -------------------------------------------------------------- clientes
    yield from _modulo(d, "clientes", "Clientes", "Clientes", espera=1100)
    yield from d.clicar_linha("Maria Aparecida", espera=800)
    yield from d.clicar(d.botao("Ver ficha"), espera=2600)
    if d.tem_dialogo():
        yield from d.fechar_dialogo()

    # ----------------------------------------------------------------- fecho
    yield from d.tela_toda(espera=900)
    d.g.destaque = ""
    yield from d.cartao(cartao_vertical(FILEIRA, 2.4, sair=False), 2.4, manter=True)


ROTEIROS = {"pequena-empresa": pequena_empresa}

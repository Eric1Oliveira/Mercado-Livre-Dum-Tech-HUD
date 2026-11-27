"""A camera do video em pe: o pedaco do Hub que aparece, sem cortar nenhuma letra.

O quadro em pe (Clips do Mercado Livre) mostra so uma parte da tela do Hub, com
zoom. A borda dessa parte nunca pode passar no meio de um texto:

- `caixas_de_texto` acha onde ha texto na janela (rotulos, botoes, o texto de cada
  campo, as celulas das tabelas, abas, cabecalhos e o que o Hub desenha sozinho);
- `vista_sem_corte` parte do que o roteiro quer mostrar e mexe nas bordas ate
  nenhuma cortar uma dessas caixas. Cortar um campo vazio ou o fundo de um cartao
  pode; cortar letra, nao.
"""

from __future__ import annotations

import os
import re

from PySide6.QtCore import QModelIndex, QPoint, QRectF, Qt
from PySide6.QtWidgets import (
    QAbstractButton,
    QAbstractItemView,
    QAbstractSpinBox,
    QComboBox,
    QHeaderView,
    QLabel,
    QLineEdit,
    QPlainTextEdit,
    QScrollBar,
    QTableView,
    QTabBar,
    QTextEdit,
    QWidget,
)

FOLGA = 8          # px do Hub entre a borda da vista e o texto mais perto
ALTURA_MINIMA = 220   # px do Hub: a vista nao encolhe na altura abaixo disso
AVISAR = bool(os.environ.get("VIDEO_PASSOS"))   # conferir: avisa se alguma vista ainda corta texto
_DIREITA, _CENTRO = 0x2, 0x4   # Qt.AlignRight, Qt.AlignHCenter


def _int(alinhamento) -> int:
    if alinhamento is None:
        return 0
    return int(getattr(alinhamento, "value", alinhamento))


def _faixa(r: QRectF, avanco: float, alinhamento: int, folga: float = 10) -> QRectF:
    """Onde o texto fica dentro de `r`, pelo alinhamento (o resto do retangulo e vazio)."""
    largura = min(r.width(), avanco + 2 * folga)
    if alinhamento & _DIREITA:
        x = r.right() - largura
    elif alinhamento & _CENTRO:
        x = r.center().x() - largura / 2
    else:
        x = r.left()
    return QRectF(x, r.top(), largura, r.height())


def _desenha_sozinho(w: QWidget) -> bool:
    """Widget do Hub com paintEvent proprio (grafico, cartao, selo): pode ter texto desenhado."""
    for classe in type(w).__mro__:
        if classe.__module__.startswith(("PySide6", "Shiboken", "builtins")):
            return False
        if "paintEvent" in classe.__dict__:
            return True
    return False


def caixas_de_texto(janela: QWidget) -> list[QRectF]:
    """Retangulos (em pixels da janela) onde ha texto ou desenho que nao pode ser cortado."""
    caixas: list[QRectF] = []

    def poe(w: QWidget, r: QRectF) -> None:
        visivel = QRectF(w.visibleRegion().boundingRect())   # o que o pai/rolagem nao esconde
        dentro = r.intersected(visivel)
        if dentro.width() < 1 or dentro.height() < 1:
            return
        # meio escondido pela rolagem (a ultima linha da tabela): o proprio Hub ja corta esse
        # texto - a caixa vai inteira, passando da borda, e a camera o deixa de fora
        r = r if (r.width() - dentro.width() > 2 or r.height() - dentro.height() > 2) else dentro
        canto = w.mapTo(janela, QPoint(0, 0))
        caixas.append(r.translated(canto.x(), canto.y()))

    for w in janela.findChildren(QWidget):
        if not w.isVisible() or w.width() < 2 or w.height() < 2 or isinstance(w, QScrollBar):
            continue
        pai = w.parentWidget()
        if isinstance(w, QLabel):
            texto = w.text()
            if texto:   # onde o texto cai de verdade (quebrado em linhas, se for o caso)
                limpo = re.sub(r"<br\s*/?>", "\n", texto) if "<" in texto else texto
                limpo = re.sub(r"<[^>]+>", "", limpo).replace("&nbsp;", " ").replace("&amp;", "&")
                bandeiras = _int(w.alignment()) | (int(Qt.TextFlag.TextWordWrap.value) if w.wordWrap() else 0)
                r = QRectF(w.fontMetrics().boundingRect(w.contentsRect(), bandeiras, limpo))
                poe(w, r.adjusted(-3, -2, 3 + r.width() * 0.03, 2))   # folga: negrito/rich text mede um pouco mais
            elif w.pixmap() is not None and not w.pixmap().isNull():
                poe(w, QRectF(w.contentsRect()))
        elif isinstance(w, (QAbstractButton, QComboBox, QAbstractSpinBox)):
            poe(w, QRectF(w.rect()))
        elif isinstance(w, QLineEdit):
            if isinstance(pai, (QComboBox, QAbstractSpinBox)):
                continue                                         # ja entrou inteiro
            texto = w.text() or w.placeholderText()
            if texto:   # o texto comeca depois do icone da busca, quando tem
                poe(w, _faixa(QRectF(w.rect()), w.fontMetrics().horizontalAdvance(texto) + 30,
                              _int(w.alignment()), 12))
        elif isinstance(w, QTabBar):
            for i in range(w.count()):
                poe(w, QRectF(w.tabRect(i)))
        elif isinstance(w, QHeaderView):
            _cabecalho(w, poe)
        elif isinstance(w, QAbstractItemView):
            _celulas(w, poe)
        elif isinstance(w, (QTextEdit, QPlainTextEdit)):
            poe(w, QRectF(w.rect()))
        elif _desenha_sozinho(w) and not isinstance(pai, QAbstractItemView) and w.width() <= 700:
            # grafico, selo, barra: desenho inteiro. Quem tem filhos e moldura (barra do topo,
            # cartao) - o texto dele sao os filhos, que ja entram um a um
            if not any(f.isVisible() for f in w.findChildren(QWidget)):
                poe(w, QRectF(w.rect()))
    return caixas


def _cabecalho(h: QHeaderView, poe) -> None:
    modelo = h.model()
    if modelo is None:
        return
    fm = h.fontMetrics()
    for secao in range(h.count()):
        if h.isSectionHidden(secao):
            continue
        pos, tamanho = h.sectionViewportPosition(secao), h.sectionSize(secao)
        texto = str(modelo.headerData(secao, h.orientation(), Qt.ItemDataRole.DisplayRole) or "")
        if not texto:
            continue
        alinhamento = _int(modelo.headerData(secao, h.orientation(), Qt.ItemDataRole.TextAlignmentRole)
                           or h.defaultAlignment())
        if h.orientation() == Qt.Orientation.Horizontal:
            r = QRectF(pos, 0, tamanho, h.viewport().height())
        else:
            r = QRectF(0, pos, h.viewport().width(), tamanho)
        poe(h.viewport(), _faixa(r, fm.horizontalAdvance(texto), alinhamento, 12))


def _celulas(v: QAbstractItemView, poe) -> None:
    modelo, vp = v.model(), v.viewport()
    if modelo is None:
        return
    raiz = v.rootIndex() if v.rootIndex().isValid() else QModelIndex()
    linhas = modelo.rowCount(raiz)
    if linhas == 0:   # lista vazia: o Hub escreve um aviso no meio ("Bipe ou digite o primeiro item...")
        meio = QRectF(vp.width() / 2 - 240, vp.height() / 2 - 26, 480, 52)
        poe(vp, meio.intersected(QRectF(vp.rect())))
        return
    try:
        colunas = modelo.columnCount(raiz)
    except TypeError:   # modelo de lista (QAbstractListModel): uma coluna so
        colunas = 1
    if isinstance(v, QTableView):
        primeira = max(0, v.rowAt(0))
        ultima = v.rowAt(vp.height() - 1)
        faixa_linhas = range(primeira, (ultima if ultima >= 0 else linhas - 1) + 1)
    else:
        faixa_linhas = range(min(linhas, 300))
    fm = v.fontMetrics()
    area = QRectF(vp.rect())
    # delegate do Hub desenha a linha do jeito dele (nome, codigo, saldo, preco): a celula inteira
    proprio = not type(v.itemDelegate()).__module__.startswith("PySide6")
    for linha in faixa_linhas:
        for coluna in range(min(colunas, 40)):
            indice = modelo.index(linha, coluna, raiz)
            r = QRectF(v.visualRect(indice))
            if not r.intersects(area):
                continue
            texto = str(modelo.data(indice, Qt.ItemDataRole.DisplayRole) or "")
            icone = modelo.data(indice, Qt.ItemDataRole.DecorationRole) is not None
            if not texto and not icone:
                continue
            if proprio or v.itemDelegateForColumn(coluna) is not None:
                poe(vp, r.intersected(area))
                continue
            alinhamento = _int(modelo.data(indice, Qt.ItemDataRole.TextAlignmentRole))
            poe(vp, _faixa(r, fm.horizontalAdvance(texto) + (26 if icone else 0), alinhamento, 14))


def _cruza(caixa: QRectF, x: float) -> bool:
    return caixa.left() < x - 0.5 and caixa.right() > x + 0.5


def _corta(intervalos: list[tuple[float, float]], pos: float) -> bool:
    return any(a < pos - 0.5 and b > pos + 0.5 for a, b in intervalos)


def _livre(pos: float, sentido: int, intervalos: list[tuple[float, float]], minimo: float, maximo: float) -> float:
    """Anda de `pos` no `sentido` (-1 ou +1) ate o primeiro ponto que nao corta nenhum
    intervalo (a, b), e dali se afasta ate FOLGA - sem entrar no texto seguinte (duas
    celulas de tabela encostadas: a borda para entre elas, nao atravessa a fileira toda)."""
    andou = True
    while andou:
        andou = False
        for a, b in intervalos:
            if a < pos - 0.5 and b > pos + 0.5:
                pos, andou = (a if sentido < 0 else b), True
    return _com_folga(pos, sentido, intervalos, minimo, maximo)


def _com_folga(pos: float, sentido: int, intervalos: list[tuple[float, float]], minimo: float, maximo: float) -> float:
    """Afasta a borda ate FOLGA do texto, parando antes do proximo texto."""
    if sentido < 0:
        pos = max([pos - FOLGA] + [b for a, b in intervalos if pos - FOLGA < b <= pos + 0.5])
    else:
        pos = min([pos + FOLGA] + [a for a, b in intervalos if pos - 0.5 <= a < pos + FOLGA])
    return max(minimo, min(maximo, pos))


def vista_sem_corte(foco: QRectF, caixas: list[QRectF], limite: QRectF,
                    largura_minima: float, proporcao: float, altura_minima: float = ALTURA_MINIMA) -> QRectF:
    """A vista que mostra `foco` e cuja borda nao passa no meio de nenhuma caixa.

    `proporcao` = altura/largura do cartao do video. Numa vista alta e estreita a
    borda do lado sempre acaba cortando alguma linha da tela; entao, quando o texto
    cortado esta longe do foco (acima ou abaixo), a vista encolhe na altura e o deixa
    de fora. So o texto na altura do foco faz a vista crescer para o lado (o zoom
    diminui um pouco). Em cima e embaixo: deixa de fora se o foco continua inteiro.
    """
    largura = min(limite.width(), max(largura_minima, foco.width() + 2 * FOLGA))
    altura = min(limite.height(), max(largura * proporcao, foco.height() + 2 * FOLGA))
    esq = max(limite.left(), min(limite.right() - largura, foco.center().x() - largura / 2))
    topo = max(limite.top(), min(limite.bottom() - altura, foco.center().y() - altura / 2))
    dir_, base = esq + largura, topo + altura
    so_inclui = {"topo": False, "base": False}

    for _ in range(48):
        mudou = False
        for lado in (-1, +1):
            x = esq if lado < 0 else dir_
            cortadas = [c for c in caixas if c.top() < base - 2 and c.bottom() > topo + 2 and _cruza(c, x)]
            if not cortadas:
                continue
            mudou = True
            na_largura = [(c.top(), c.bottom()) for c in caixas if c.left() < dir_ - 2 and c.right() > esq + 2]
            junto = [c for c in cortadas if c.top() < foco.bottom() + 6 and c.bottom() > foco.top() - 6]
            if not junto:   # longe do foco: sai encolhendo a altura - um texto por vez, o mais perto antes
                acima = [c for c in cortadas if c.bottom() <= foco.top() - 6]
                abaixo = [c for c in cortadas if c.top() >= foco.bottom() + 6]
                if acima:
                    perto = max(acima, key=lambda c: c.bottom())
                    novo = _livre(perto.bottom(), +1, na_largura, limite.top(), limite.bottom())
                    if novo <= foco.top() - 2 and base - novo >= altura_minima:
                        topo = novo
                    else:
                        junto = [perto]
                if abaixo and not junto:
                    perto = min(abaixo, key=lambda c: c.top())
                    novo = _livre(perto.top(), -1, na_largura, limite.top(), limite.bottom())
                    if novo >= foco.bottom() + 2 and novo - topo >= altura_minima:
                        base = novo
                    else:
                        junto = [perto]
            if junto:   # na altura do foco (ou colado nele): a vista cresce so ate o fim desse texto
                na_altura = [(c.left(), c.right()) for c in caixas if c.top() < base - 2 and c.bottom() > topo + 2]
                borda = min(c.left() for c in junto) if lado < 0 else max(c.right() for c in junto)
                x = _com_folga(borda, lado, na_altura, limite.left(), limite.right())
                esq, dir_ = (x, dir_) if lado < 0 else (esq, x)

        na_largura = [(c.top(), c.bottom()) for c in caixas if c.left() < dir_ - 2 and c.right() > esq + 2]
        if _corta(na_largura, topo):
            fora = _livre(topo, +1, na_largura, limite.top(), limite.bottom())
            if not so_inclui["topo"] and fora <= foco.top() - 2 and base - fora >= altura_minima:
                topo = fora
            else:   # deixar de fora cortaria o foco: inclui (e dai em diante so inclui)
                so_inclui["topo"] = True
                topo = _livre(topo, -1, na_largura, limite.top(), limite.bottom())
            mudou = True
        if _corta(na_largura, base):
            fora = _livre(base, -1, na_largura, limite.top(), limite.bottom())
            if not so_inclui["base"] and fora >= foco.bottom() + 2 and fora - topo >= altura_minima:
                base = fora
            else:
                so_inclui["base"] = True
                base = _livre(base, +1, na_largura, limite.top(), limite.bottom())
            mudou = True
        if not mudou:
            break
    vista = QRectF(esq, topo, dir_ - esq, base - topo)
    if AVISAR and cortes(vista, caixas):   # nao deveria acontecer: avisa quem grava
        print(f"camera: a vista {[round(n) for n in vista.getRect()]} ainda corta "
              f"{[[round(n) for n in c.getRect()] for c in cortes(vista, caixas)]}", flush=True)
    return vista


def cortes(vista: QRectF, caixas: list[QRectF]) -> list[QRectF]:
    """As caixas que a borda de `vista` corta (para conferir o video)."""
    achadas = []
    for c in caixas:
        dentro_v = c.top() < vista.bottom() - 2 and c.bottom() > vista.top() + 2
        dentro_h = c.left() < vista.right() - 2 and c.right() > vista.left() + 2
        if (dentro_v and (_cruza(c, vista.left()) or _cruza(c, vista.right()))) or \
           (dentro_h and (_corta([(c.top(), c.bottom())], vista.top()) or _corta([(c.top(), c.bottom())], vista.bottom()))):
            achadas.append(c)
    return achadas

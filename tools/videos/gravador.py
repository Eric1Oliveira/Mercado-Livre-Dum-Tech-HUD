"""Grava o Hub de verdade em MP4: cursor, cliques, digitacao e legendas.

COMO FUNCIONA
    O Hub roda de verdade (sem janela na tela, QT_QPA_PLATFORM=offscreen). Um
    relogio fotografa a janela ~25 vezes por segundo, cola por cima o que
    estiver aberto (dialogo, menu, lista de sugestoes), desenha o cursor e a
    legenda, e manda o quadro cru para o ffmpeg.

O ROTEIRO E UM GERADOR
    Cada passo devolve (yield) quantos milissegundos esperar. Clique e tecla
    vao por `QTimer.singleShot(0, ...)`: um clique que abre `dialog.exec()`
    trava quem clicou ate o dialogo fechar - e o roteiro precisa continuar
    rodando la dentro para preencher o dialogo.

TEMPO REAL
    O quadro e escrito pelo relogio de verdade: se uma foto atrasar, o
    ultimo quadro se repete - o video fica na velocidade em que o Hub andou.
"""

from __future__ import annotations

import math
import os
import subprocess
import time
import unicodedata
from functools import lru_cache

from PySide6.QtCore import QByteArray, QPoint, QPointF, QRectF, Qt, QTimer
from PySide6.QtGui import (
    QColor,
    QFont,
    QImage,
    QLinearGradient,
    QPainter,
    QPainterPath,
    QPen,
    QPolygonF,
)
from PySide6.QtSvg import QSvgRenderer
from PySide6.QtTest import QTest
from PySide6.QtWidgets import (
    QAbstractButton,
    QAbstractSpinBox,
    QApplication,
    QComboBox,
    QDialog,
    QFormLayout,
    QLabel,
    QLineEdit,
    QMenu,
    QPlainTextEdit,
    QTextEdit,
    QWidget,
)

from camera import AVISAR, caixas_de_texto, cortes, vista_sem_corte

VIOLETA = QColor("#7353F6")
FONTE = "Plus Jakarta Sans"


def _sem_acento(texto: str) -> str:
    texto = unicodedata.normalize("NFD", texto or "")
    # "Receber  (F12)" -> "receber": o que vem depois de dois espacos e atalho
    return "".join(c for c in texto if unicodedata.category(c) != "Mn").lower().strip().split("  ")[0].strip()


def _igual(a: str, b: str) -> bool:
    return " ".join(_sem_acento(a).split()) == " ".join(_sem_acento(b).split())


def _tecla_de_texto(alvo: QWidget, letra: str) -> None:
    """Digita uma letra. O QTest so conhece ASCII: com "ç" ou "ã" ele derruba o
    processo (qFatal) - entao acento vai como evento de tecla com o texto pronto."""
    if letra.isascii():
        QTest.keyClicks(alvo, letra)
        return
    from PySide6.QtGui import QKeyEvent
    from PySide6.QtCore import QEvent
    for tipo in (QEvent.Type.KeyPress, QEvent.Type.KeyRelease):
        QApplication.sendEvent(alvo, QKeyEvent(tipo, 0, Qt.KeyboardModifier.NoModifier, letra))


def _ease(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


class Gravador:
    """Fotografa `janela` + o que estiver por cima e manda para o ffmpeg."""

    def __init__(self, janela: QWidget, saida: str, ffmpeg: str, fps: int = 25, web: bool | None = None) -> None:
        self.janela = janela
        self.fps = fps
        self.saida = saida
        self.largura, self.altura = janela.width(), janela.height()
        # web (catalogo "Passo a passo" do site): tamanho nativo e compressao forte para tela de
        # programa (quase tudo parado) - fica com uma fracao do peso, sem perder a leitura
        self.web = bool(os.environ.get("VIDEO_WEB")) if web is None else web
        # vertical (Clips do Mercado Livre, 9:16): uma camera segue a acao com zoom - a tela
        # inteira do Hub num quadro em pe ficaria ilegivel no celular. Ver _vertical().
        self.vertical = bool(os.environ.get("VIDEO_VERTICAL"))
        self.sem_legenda = self.vertical or bool(os.environ.get("VIDEO_SEM_LEGENDA"))
        # em pe o relogio e o do proprio video (quadro N = N/fps s): um quadro que demora para
        # ficar pronto nao vira tranco - o movimento sai liso mesmo com a foto em dobro
        self.virtual = self.vertical
        self._agenda: tuple[float, object] | None = None   # (segundo do video, o que chamar)
        #: em pe a tela do Hub e fotografada em dobro: o zoom nao borra a letra
        self.dpr = 2 if self.vertical else 1
        if self.vertical:
            self.fps = fps = 30
        self.destaque = ""        # vertical: o modulo aceso na fileira de cima
        self._luz: dict[str, float] = {}   # o quanto cada modulo da fileira esta aceso (acende devagar)
        self.modulos_topo: list[tuple[str, str, str, str]] = []   # (chave, nome, cor, icone)
        #: vertical: o que a camera mostra - (widget, retangulo nele) do ultimo gesto ou de Diretor.mostrar
        self.foco: list[tuple[QWidget, QRectF]] = []
        self.foco_n = 0
        self.panorama = True      # a tela toda (Diretor.tela_toda); um gesto com zoom desliga
        self._cam: list[float] | None = None   # centro x, centro y, log da largura, log da altura
        self._vel = [0.0, 0.0, 0.0, 0.0]          # por segundo
        self._destino: list[float] | None = None
        self._ida: tuple | None = None            # (inicio, duracao, de, tangente, para, abertura)
        self._alvo_hub: QRectF | None = None   # o ultimo plano escolhido para o foco (sem corte)
        self._avisado = None
        self._ultima_tela: QImage | None = None
        self._fusao: tuple[QImage, float] | None = None   # (tela de antes, inicio): a troca de tela
        self._dialogos: tuple[int, ...] = ()
        self._saida: QImage | None = None                 # o ultimo quadro em pe entregue
        self._fusao_saida: tuple[QImage, float] | None = None
        self._em_cartao = False
        if self.vertical:
            saida_l, saida_a = 1080, 1920
            codec = ["-preset", "medium", "-crf", "19"]
        else:
            saida_l, saida_a = self.largura, self.altura
            codec = (["-preset", "slow", "-crf", "30", "-tune", "stillimage", "-g", "250"] if self.web else
                     # grava no tamanho de um notebook (tudo maior na tela) e entrega em Full HD
                     ["-vf", "scale=1920:1080:flags=lanczos", "-preset", "medium", "-crf", "19"])
        self.saida_l, self.saida_a = saida_l, saida_a
        self.proc = subprocess.Popen(
            [ffmpeg, "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgra",
             "-s", f"{saida_l}x{saida_a}", "-r", str(fps), "-i", "-",
             "-c:v", "libx264", *codec, "-pix_fmt", "yuv420p", "-movflags", "+faststart", saida],
            stdin=subprocess.PIPE)
        self.passos: list[tuple[float, str]] = []   # (segundo, legenda): vira a lista de passos do site
        self.escritos = 0
        self.inicio = time.monotonic()
        self.ultimo: bytes | None = None
        # cursor
        self.cursor = QPointF(self.largura * 0.6, self.altura * 0.55)
        self._de = self._para = self.cursor
        self._t0 = 0.0
        self._dur = 0.0
        self._clique: tuple[float, QPointF] | None = None
        self.cursor_visivel = True
        # legenda e cartao de abertura
        self.legenda = ""
        self._legenda_t = 0.0
        self.cartao = None  # funcao(painter, agora) que desenha o quadro inteiro
        self.relogio = QTimer()
        self.relogio.setInterval(int(1000 / fps))
        self.relogio.timeout.connect(self._tick)

    # ---------------------------------------------------------------- tempo --
    def agora(self) -> float:
        if self.virtual:
            return self.escritos / self.fps
        return time.monotonic() - self.inicio

    def depois(self, ms: int, funcao) -> None:
        """Chama `funcao` daqui a `ms` no tempo do video (o roteiro espera por aqui)."""
        if not self.virtual or ms <= 0:
            QTimer.singleShot(max(0, int(ms)), funcao)
        else:
            self._agenda = (self.agora() + ms / 1000, funcao)

    def comecar(self) -> None:
        self.inicio = time.monotonic()
        self.relogio.start()

    def terminar(self) -> None:
        self.relogio.stop()
        self._tick()
        self.proc.stdin.close()
        self.proc.wait()
        if self.web:                                  # os passos com o tempo de cada um, ao lado do .mp4
            import json
            with open(os.path.splitext(self.saida)[0] + ".passos.json", "w", encoding="utf-8") as arquivo:
                json.dump({"duracao": round(self.agora(), 1),
                           "passos": [{"t": t, "texto": texto} for t, texto in self.passos]},
                          arquivo, ensure_ascii=False, indent=1)

    def _tick(self) -> None:
        if self.virtual:   # um quadro por vez; o roteiro anda quando o video chega na hora dele
            self.proc.stdin.write(self._quadro())
            self.escritos += 1
            if self._agenda is not None and self.agora() >= self._agenda[0] - 1e-6:
                funcao, self._agenda = self._agenda[1], None
                QTimer.singleShot(0, funcao)
            return
        devidos = int(self.agora() * self.fps) + 1
        if devidos <= self.escritos:
            return
        quadro = self._quadro()
        faltam = devidos - self.escritos
        for _ in range(faltam):
            self.proc.stdin.write(quadro)
        self.escritos = devidos

    # --------------------------------------------------------------- cursor --
    def mover_para(self, ponto: QPointF, dur: float) -> None:
        self._de = self._cursor_agora()
        self._para = QPointF(ponto)
        self._t0 = self.agora()
        self._dur = max(0.01, dur)

    def _cursor_agora(self) -> QPointF:
        t = _ease((self.agora() - self._t0) / self._dur) if self._dur else 1.0
        return self._de + (self._para - self._de) * t

    def marcar_clique(self) -> None:
        self._clique = (self.agora(), self._cursor_agora())

    def dizer(self, texto: str) -> None:
        if texto != self.legenda:
            self.legenda = texto
            self._legenda_t = self.agora()
            if texto:
                self.passos.append((round(self._legenda_t, 1), texto))

    # --------------------------------------------------------------- quadro --
    def _quadro(self) -> bytes:
        agora = self.agora()
        if self.vertical:
            return bytes(self._quadro_em_pe(agora).constBits())
        img = QImage(self.largura, self.altura, QImage.Format.Format_ARGB32_Premultiplied)
        p = QPainter(img)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        if self.cartao is not None:
            self.cartao(p, agora)
        else:
            p.drawPixmap(0, 0, self.janela.grab())
            self._por_cima(p)
            if not self.sem_legenda:
                self._desenhar_legenda(p, agora)
            if self.cursor_visivel:
                self._desenhar_clique(p, agora)
                self._desenhar_cursor(p, self._cursor_agora())
        p.end()
        return bytes(img.constBits())

    # ------------------------------------------------------------- vertical --
    #: onde a tela do Hub aparece no quadro 1080x1920. Em cima fica a marca e os modulos;
    #: embaixo, livre - o Clips do Mercado Livre cobre essa faixa com o anuncio.
    TELA = QRectF(36, 400, 1008, 1150)
    #: largura minima da vista (em pixels do Hub): menor = mais zoom
    VISTA_LARGURA = 600
    ZOOM_MAXIMO = 2.0
    #: camera: quanto dura cada ida a um plano novo (s) - saida e chegada suaves
    IDA_MIN, IDA_MAX = 0.6, 1.1
    #: indo longe, a camera abre um pouco no caminho e fecha na chegada (nao varre a tela no zoom)
    PUXAR = 0.45
    #: troca de tela (modulo, aba, dialogo): uma fusao curta em vez do corte seco
    FUSAO = 0.32

    def _foto(self, w: QWidget):
        """A janela `w` desenhada (em dobro no video em pe)."""
        if self.dpr == 1:
            return w.grab()
        img = QImage(int(w.width() * self.dpr), int(w.height() * self.dpr), QImage.Format.Format_ARGB32_Premultiplied)
        img.setDevicePixelRatio(self.dpr)
        img.fill(Qt.GlobalColor.transparent)
        w.render(img)
        return img

    def _tela_do_hub(self) -> QImage:
        """A janela do Hub com o que esta por cima, em pixels de verdade (dpr x a janela)."""
        img = QImage(int(self.largura * self.dpr), int(self.altura * self.dpr), QImage.Format.Format_ARGB32_Premultiplied)
        img.setDevicePixelRatio(self.dpr)
        p = QPainter(img)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        p.drawImage(QRectF(0, 0, self.largura, self.altura), self._foto(self.janela))
        self._por_cima(p)
        p.end()
        img.setDevicePixelRatio(1)
        return img

    def _janelas_por_cima(self) -> list[QWidget]:
        return [w for w in QApplication.topLevelWidgets()
                if w is not self.janela and w.isVisible() and w.width() >= 8
                and w.windowType() != Qt.WindowType.ToolTip]   # dica de mouse parado: so polui o video

    def _rect_do_grupo(self, grupo) -> QRectF | None:
        """Um grupo de (widget, retangulo nele) em pixels da janela (apagado ou escondido sai)."""
        foco = None
        for w, r in grupo:
            try:
                if not w.isVisible() or w.window() is not self.janela:
                    continue
                canto = w.mapTo(self.janela, QPoint(0, 0))
            except RuntimeError:   # o widget ja foi apagado (o dialogo fechou)
                continue
            r = r.translated(canto.x(), canto.y())
            foco = r if foco is None else foco.united(r)
        return foco

    def _alvo(self) -> tuple[QRectF, list[QRectF] | None]:
        """Para onde a camera vai: o dialogo aberto; a tela toda (Diretor.tela_toda); ou o foco
        do roteiro com a borda ajustada para nao cortar letra nenhuma (camera.py).

        O plano do foco so muda quando o que deve aparecer saiu dele ou quando ele passou a
        cortar texto: o cursor andando ali dentro nao mexe a camera. Devolve (plano, caixas
        de texto - None quando nao ha o que conferir)."""
        limite = QRectF(0, 0, self.largura, self.altura)
        janelas = self._janelas_por_cima()
        dialogos = [w for w in janelas if isinstance(w, QDialog)]
        if dialogos:   # o dialogo inteiro, com a lista que ele abriu (pode passar da borda dele)
            caixa = self.lugar_do_dialogo(dialogos[-1])[0]
            for w in janelas:
                if not isinstance(w, QDialog):
                    caixa = caixa.united(self.lugar_da_janela(w)[0])
            return caixa.adjusted(-16, -16, 16, 16).intersected(limite), None
        if self.panorama or not self.foco:
            return limite, None
        foco = self._rect_do_grupo(self.foco)
        if foco is None:   # o que o roteiro apontou sumiu (o dialogo fechou): fica onde estava
            return self._alvo_hub or limite, None
        soltas = [self.lugar_da_janela(w)[0] for w in janelas]   # lista de sugestao, menu
        for r in soltas:
            foco = foco.united(r)
        caixas = caixas_de_texto(self.janela) + soltas
        atual = self._alvo_hub
        if atual is None or not atual.contains(foco) or cortes(atual, caixas):
            proporcao = self.TELA.height() / self.TELA.width()
            self._alvo_hub = vista_sem_corte(foco, caixas, limite, self.VISTA_LARGURA, proporcao)
        return self._alvo_hub, caixas

    def _mover_camera(self) -> QRectF:
        """Um passo da camera. Cada ida ao plano novo tem hora para acabar (IDA_MIN a IDA_MAX s,
        saida e chegada suaves, em log o zoom anda por igual) e termina exatamente nele: parada,
        a borda fica onde o plano sem corte mandou. Mudar de alvo no meio do caminho continua
        do jeito que a camera vinha, sem tranco."""
        alvo, caixas = self._alvo()
        L, A = float(self.largura), float(self.altura)
        agora = self.agora()
        destino = [alvo.center().x(), alvo.center().y(), math.log(alvo.width()), math.log(alvo.height())]
        if self._cam is None:   # comeca mostrando a tela toda
            self._cam = [L / 2, A / 2, math.log(L), math.log(A)]
        if self._destino is None or any(abs(a - b) > tol for a, b, tol in
                                        zip(destino, self._destino, (0.5, 0.5, 0.002, 0.002))):
            self._planejar(destino, agora)
        novo = list(self._destino)
        if self._ida is not None:
            t0, dur, p0, m0, p1, bojo = self._ida
            s = min(1.0, (agora - t0) / dur)
            if s >= 1:
                self._ida = None
            else:   # Hermite: sai com a velocidade que tinha, chega parada
                h00, h10, h01 = 2 * s ** 3 - 3 * s ** 2 + 1, s ** 3 - 2 * s ** 2 + s, -2 * s ** 3 + 3 * s ** 2
                novo = [h00 * a + h10 * m + h01 * b for a, m, b in zip(p0, m0, p1)]
                abre = bojo * 4 * s * (1 - s)
                novo[2] += abre
                novo[3] += abre
        w, h = min(L, math.exp(novo[2])), min(A, math.exp(novo[3]))
        cx = min(max(novo[0], w / 2), L - w / 2)
        cy = min(max(novo[1], h / 2), A - h / 2)
        novo = [cx, cy, math.log(w), math.log(h)]
        self._vel = [(n - c) * self.fps for n, c in zip(novo, self._cam)]
        self._cam = novo
        vista = QRectF(cx - w / 2, cy - h / 2, w, h)
        if AVISAR and caixas and self._ida is None:   # parada: confere se corta letra
            chave = (self.foco_n, round(alvo.left()), round(alvo.top()), round(alvo.width()))
            if self._avisado != chave:
                self._avisado = chave
                if cortes(vista, caixas):
                    print(f"  ! {agora:.1f}s plano {self.foco_n} {alvo} corta: {cortes(vista, caixas)[:3]}", flush=True)
        return vista

    def _planejar(self, destino: list[float], agora: float) -> None:
        """Uma ida nova ate `destino`: mais longe, mais demorada; indo longe sem mudar o zoom, a
        camera abre um pouco no meio do caminho (nao varre a tela de perto)."""
        p0 = list(self._cam)
        longe = math.hypot(destino[0] - p0[0], destino[1] - p0[1]) / math.exp(p0[2])   # em larguras do plano
        zoom = abs(destino[2] - p0[2])
        dur = min(self.IDA_MAX, max(self.IDA_MIN, 0.5 + 0.4 * (longe + zoom)))
        bojo = max(0.0, math.log(1 + self.PUXAR * longe) - zoom)
        self._ida = (agora, dur, p0, [v * dur for v in self._vel], list(destino), bojo)
        self._destino = list(destino)

    def fundir(self) -> None:
        """A tela vai mudar inteira (modulo, aba): o quadro de agora some numa fusao curta."""
        if self._ultima_tela is not None:
            self._fusao = (self._ultima_tela, self.agora())

    def _quadro_em_pe(self, agora: float) -> QImage:
        """O quadro 1080x1920: o cartao (abertura/fecho) ou o Hub pela camera. A passagem de
        um para o outro e uma fusao - nada entra seco."""
        em_cartao = self.cartao is not None
        if em_cartao:
            img = QImage(self.saida_l, self.saida_a, QImage.Format.Format_ARGB32_Premultiplied)
            p = QPainter(img)
            p.setRenderHint(QPainter.RenderHint.Antialiasing)
            self.cartao(p, agora)
            p.end()
        else:
            img = self._vertical(self._tela_do_hub(), agora)
        if em_cartao != self._em_cartao and self._saida is not None:
            self._fusao_saida = (self._saida, agora)
        self._em_cartao = em_cartao
        if self._fusao_saida is not None:
            antes, t0 = self._fusao_saida
            some = 1 - _ease((agora - t0) / 0.5)
            if some <= 0:
                self._fusao_saida = None
            else:
                p = QPainter(img)
                p.setOpacity(some)
                p.drawImage(0, 0, antes)
                p.end()
        self._saida = img
        return img

    def _vertical(self, tela: QImage, agora: float) -> QImage:
        dialogos = tuple(id(w) for w in self._janelas_por_cima() if isinstance(w, QDialog))
        if dialogos != self._dialogos:   # dialogo abriu ou fechou: entra/sai numa fusao
            self.fundir()
            self._dialogos = dialogos
        vista = self._mover_camera()
        img = QImage(self.saida_l, self.saida_a, QImage.Format.Format_ARGB32_Premultiplied)
        p = QPainter(img)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        p.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
        fundo_vertical(p, self.saida_l, self.saida_a, agora)
        marca_vertical(p, self.saida_l, 150)
        if self.modulos_topo:
            for chave, *_ in self.modulos_topo:   # o modulo da vez acende devagar
                alvo = 1.0 if chave == self.destaque else 0.0
                atual = self._luz.get(chave, alvo)
                passo = 1 / (self.fps * 0.4)
                self._luz[chave] = min(alvo, atual + passo) if alvo > atual else max(alvo, atual - passo)
            fileira_de_modulos(p, self.saida_l, 262, self.modulos_topo, luz={k: _ease(v) for k, v in self._luz.items()})
        self._cartao_da_tela(p, tela, vista, agora)
        p.end()
        self._ultima_tela = tela
        return img

    def _cartao_da_tela(self, p: QPainter, tela: QImage, vista: QRectF, agora: float) -> None:
        """O pedaco `vista` da tela do Hub num cartao arredondado no meio da faixa reservada, do
        tamanho dele (a tela toda fica larga e baixa; o zoom num item, alto). Cursor e clique
        sao desenhados aqui, no tamanho do video - sempre visiveis, nunca borrados."""
        e = min(self.ZOOM_MAXIMO, self.TELA.width() / vista.width(), self.TELA.height() / vista.height())
        destino = QRectF(self.TELA.center().x() - vista.width() * e / 2, self.TELA.center().y() - vista.height() * e / 2,
                         vista.width() * e, vista.height() * e)
        moldura = QPainterPath()
        moldura.addRoundedRect(destino, 26, 26)
        sombra = QPainterPath()
        sombra.addRoundedRect(destino.adjusted(-4, 12, 4, 26), 30, 30)
        p.fillPath(sombra, QColor(20, 8, 70, 70))
        fonte = QRectF(vista.left() * self.dpr, vista.top() * self.dpr, vista.width() * self.dpr, vista.height() * self.dpr)
        p.save()
        p.setClipPath(moldura)
        p.drawImage(destino, tela, fonte)
        if self._fusao is not None:
            antes, t0 = self._fusao
            some = 1 - _ease((agora - t0) / self.FUSAO)
            if some <= 0:
                self._fusao = None
            else:
                p.setOpacity(some)
                p.drawImage(destino, antes, fonte)
                p.setOpacity(1)
        if self.cursor_visivel:
            def no_video(c: QPointF) -> QPointF:
                return QPointF(destino.left() + (c.x() - vista.left()) * e, destino.top() + (c.y() - vista.top()) * e)
            tamanho = max(1.35, e)
            if self._clique:
                t0, ponto = self._clique
                self._desenhar_clique(p, agora, no_video(ponto), tamanho)
            p.save()
            p.translate(no_video(self._cursor_agora()))
            p.scale(tamanho, tamanho)
            self._desenhar_cursor(p, QPointF(0, 0))
            p.restore()
        p.restore()
        p.setPen(QPen(QColor(255, 255, 255, 80), 2))
        p.setBrush(Qt.BrushStyle.NoBrush)
        p.drawPath(moldura)

    def _por_cima(self, p: QPainter) -> None:
        """Dialogos, menus e listas de sugestao: sao janelas proprias."""
        janelas = self._janelas_por_cima()
        # o dialogo antes: a lista aberta de um campo dele vem por cima dele
        for w in sorted(janelas, key=lambda j: not isinstance(j, QDialog)):
            caixa, _ = self.lugar_da_janela(w)
            if isinstance(w, QDialog):
                # o dialogo fica no meio da janela, com o fundo escurecido - e
                # encolhido se for mais alto que a tela (a do video e de notebook)
                # em pe a camera fecha no dialogo: o fundo quase some (nao sobra texto pela metade)
                p.fillRect(0, 0, self.largura, self.altura, QColor(15, 12, 30, 250 if self.vertical else 110))
                sombra = QPainterPath()
                sombra.addRoundedRect(caixa.adjusted(-2, 6, 2, 12), 16, 16)
                p.fillPath(sombra, QColor(0, 0, 0, 60))
                caminho = QPainterPath()
                caminho.addRoundedRect(caixa, 14, 14)
                p.save()
                p.setClipPath(caminho)
                self._colar(p, caixa, w)
                p.restore()
            else:
                self._colar(p, caixa, w)

    def _colar(self, p: QPainter, caixa: QRectF, w: QWidget) -> None:
        foto = self._foto(w)
        if isinstance(foto, QImage):
            p.drawImage(caixa, foto)
        else:
            p.drawPixmap(caixa.toRect(), foto)

    def lugar_da_janela(self, w: QWidget) -> tuple[QRectF, float]:
        """Onde uma janela propria aparece no video. O dialogo vai para o meio; a lista de
        sugestao, a lista do combo e o menu de um dialogo vao junto com ele (senao ficariam
        soltos onde o dialogo esta de verdade, longe do campo)."""
        if isinstance(w, QDialog):
            return self.lugar_do_dialogo(w)
        dono = w.parentWidget() or w.focusProxy()  # a lista do autocompletar nao tem pai, so focusProxy
        dono = dono.window() if dono is not None else None
        if isinstance(dono, QDialog) and dono.isVisible():
            caixa, escala = self.lugar_do_dialogo(dono)
            rel = w.mapToGlobal(QPoint(0, 0)) - dono.mapToGlobal(QPoint(0, 0))
            return QRectF(caixa.x() + rel.x() * escala, caixa.y() + rel.y() * escala,
                          w.width() * escala, w.height() * escala), escala
        pos = w.mapToGlobal(QPoint(0, 0)) - self.janela.mapToGlobal(QPoint(0, 0))
        return QRectF(pos.x(), pos.y(), w.width(), w.height()), 1.0

    def lugar_do_dialogo(self, w: QWidget) -> tuple[QRectF, float]:
        """Onde o dialogo aparece no video (e em que escala)."""
        margem = 14
        escala = min(1.0, (self.altura - 2 * margem) / max(1, w.height()),
                     (self.largura - 2 * margem) / max(1, w.width()))
        largura, altura = w.width() * escala, w.height() * escala
        return QRectF((self.largura - largura) / 2, max(margem, (self.altura - altura) / 2),
                      largura, altura), escala

    def _desenhar_cursor(self, p: QPainter, c: QPointF) -> None:
        seta = QPolygonF([QPointF(0, 0), QPointF(0, 22), QPointF(6, 17), QPointF(10.5, 26),
                          QPointF(14, 24.5), QPointF(9.8, 15.8), QPointF(17, 15.5)])
        seta.translate(c)
        p.setPen(QPen(QColor(255, 255, 255), 2.2))
        p.setBrush(QColor(20, 20, 28))
        p.drawPolygon(seta)

    def _desenhar_clique(self, p: QPainter, agora: float, onde: QPointF | None = None, escala: float = 1.0) -> None:
        if not self._clique:
            return
        t0, ponto = self._clique
        ponto = onde if onde is not None else ponto
        t = (agora - t0) / 0.45
        if t > 1:
            return
        raio = (8 + 26 * _ease(t)) * escala
        cor = QColor(VIOLETA)
        cor.setAlphaF(0.55 * (1 - t))
        p.setPen(Qt.PenStyle.NoPen)
        p.setBrush(cor)
        p.drawEllipse(ponto, raio, raio)

    def _desenhar_legenda(self, p: QPainter, agora: float) -> None:
        if not self.legenda:
            return
        aparecer = _ease((agora - self._legenda_t) / 0.3)
        fonte = QFont(FONTE, 17)
        fonte.setWeight(QFont.Weight.DemiBold)
        p.setFont(fonte)
        metrica = p.fontMetrics()
        largura = min(self.largura - 160, metrica.horizontalAdvance(self.legenda) + 64)
        altura = 58
        x = (self.largura - largura) / 2
        y = self.altura - altura - 34 + (1 - aparecer) * 14
        p.setOpacity(aparecer)
        caixa = QPainterPath()
        caixa.addRoundedRect(QRectF(x, y, largura, altura), 18, 18)
        p.fillPath(caixa, QColor(23, 23, 31, 232))
        p.fillRect(QRectF(x + 22, y + altura / 2 - 5, 10, 10), VIOLETA)
        p.setPen(QColor("#ffffff"))
        p.drawText(QRectF(x + 42, y, largura - 60, altura), Qt.AlignmentFlag.AlignVCenter, self.legenda)
        p.setOpacity(1)


# ============================================================ cartoes (abertura)
@lru_cache(maxsize=64)
def icone_svg(caminho: str, cor: str, lado: int, traco: float = 1.8) -> QImage:
    svg = (f"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='{cor}' "
           f"stroke-width='{traco}' stroke-linecap='round' stroke-linejoin='round'><path d='{caminho}'/></svg>")
    img = QImage(lado, lado, QImage.Format.Format_ARGB32_Premultiplied)
    img.fill(Qt.GlobalColor.transparent)
    p = QPainter(img)
    p.setRenderHint(QPainter.RenderHint.Antialiasing)
    QSvgRenderer(QByteArray(svg.encode())).render(p)
    p.end()
    return img


GRADE = "M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z"


# ======================================================= quadro em pe (9:16)
def fundo_vertical(p: QPainter, largura: int, altura: int, agora: float = 0.0) -> None:
    """O violeta da marca, com a grade grande passando devagar ao fundo."""
    g = QLinearGradient(0, 0, largura, altura)
    g.setColorAt(0, QColor("#6a48f2"))
    g.setColorAt(0.55, QColor("#7c5cf7"))
    g.setColorAt(1, QColor("#9d86fb"))
    p.fillRect(0, 0, largura, altura, g)
    p.setOpacity(0.08)
    p.drawImage(int(largura * 0.30), int(altura * 0.60 - agora * 4), _grade_grande(int(largura * 0.95)))
    p.setOpacity(1)


_cache_grade: dict[int, QImage] = {}


def _grade_grande(lado: int) -> QImage:
    if lado not in _cache_grade:
        _cache_grade[lado] = icone_svg(GRADE, "#ffffff", lado, 0.9)
    return _cache_grade[lado]


def marca_vertical(p: QPainter, largura: int, y: float, escala: float = 1.0) -> None:
    """Selo da grade + "DumTech Hub", centralizados."""
    lado = 84 * escala
    f = QFont(FONTE, int(40 * escala))
    f.setWeight(QFont.Weight.ExtraBold)
    p.setFont(f)
    texto = "DumTech Hub"
    largura_texto = p.fontMetrics().horizontalAdvance(texto)
    x = (largura - (lado + 22 * escala + largura_texto)) / 2
    selo = QPainterPath()
    selo.addRoundedRect(QRectF(x, y, lado, lado), 24 * escala, 24 * escala)
    p.fillPath(selo, QColor(255, 255, 255, 50))
    icone = icone_svg(GRADE, "#ffffff", int(lado * 0.56), 2)
    p.drawImage(QPointF(x + lado * 0.22, y + lado * 0.22), icone)
    p.setPen(QColor("#ffffff"))
    p.drawText(QRectF(x + lado + 22 * escala, y, largura_texto + 10, lado), Qt.AlignmentFlag.AlignVCenter, texto)


def fileira_de_modulos(p: QPainter, largura: int, y: float, modulos, destaque: str = "",
                       luz: dict[str, float] | None = None) -> None:
    """Os modulos do anuncio lado a lado; o que esta na tela fica aceso. `luz` (0 a 1 por
    modulo) deixa a troca gradual: um apaga enquanto o outro acende."""
    if luz is None:
        luz = {m[0]: 1.0 if m[0] == destaque else 0.0 for m in modulos}
    algum = max(luz.values(), default=0.0)
    n = len(modulos)
    passo = min(236.0, (largura - 80) / max(1, n))
    x0 = (largura - passo * n) / 2
    f = QFont(FONTE, 19)
    f.setWeight(QFont.Weight.Bold)
    p.setFont(f)
    for i, (chave, nome, cor, icone) in enumerate(modulos):
        aceso = luz.get(chave, 0.0)
        caixa = QRectF(x0 + i * passo + 10, y, passo - 20, 104)
        fundo = QPainterPath()
        fundo.addRoundedRect(caixa, 26, 26)
        opaco = 1 - 0.5 * algum * (1 - aceso)
        p.setOpacity(opaco)
        p.fillPath(fundo, QColor(255, 255, 255, 46))
        if aceso > 0:
            p.setOpacity(opaco * aceso)
            p.fillPath(fundo, QColor(cor))
            p.setOpacity(opaco)
        p.drawImage(QPointF(caixa.center().x() - 20, caixa.y() + 14), icone_svg(icone, "#ffffff", 40, 2))
        p.setPen(QColor("#ffffff"))
        p.drawText(QRectF(caixa.x(), caixa.y() + 60, caixa.width(), 36), Qt.AlignmentFlag.AlignCenter, nome)
    p.setOpacity(1)


def cartao_vertical(modulos, duracao: float, sair: bool = True):
    """Abertura/encerramento do video em pe: a marca grande e os modulos do anuncio. Sem frase."""

    def desenhar(p: QPainter, agora: float, t0: list = []) -> None:  # noqa: B006 - guarda o inicio
        if not t0:
            t0.append(agora)
        t = agora - t0[0]
        largura, altura = p.device().width(), p.device().height()
        fundo_vertical(p, largura, altura, agora)
        entra = _ease(t / 0.6)
        p.setOpacity(entra)
        marca_vertical(p, largura, altura * 0.36 + (1 - entra) * 30, 1.45)
        p.setOpacity(1)
        aparece = _ease((t - 0.35) / 0.6)
        if aparece > 0:
            p.setOpacity(aparece)
            fileira_de_modulos(p, largura, altura * 0.36 + 190 + (1 - aparece) * 24, modulos, "")
            p.setOpacity(1)
        sai = _ease((t - (duracao - 0.35)) / 0.35)
        if sair and sai > 0:
            p.fillRect(0, 0, largura, altura, QColor(124, 92, 247, int(255 * sai)))

    return desenhar


def cartao_de_titulo(largura: int, altura: int, sobre: str, titulo: str, texto: str,
                     icone: str = GRADE, cor: str = "#7353F6", duracao: float = 3.2,
                     sair: bool = True):
    """`sair`: some no fim (abertura); o encerramento fica ate o video acabar."""
    """Abertura/encerramento: fundo violeta, icone do modulo, titulo grande."""
    marca = icone_svg(GRADE, "#ffffff", 30, 2)
    simbolo = icone_svg(icone, "#ffffff", 72, 1.7)
    fundo = icone_svg(GRADE, "#ffffff", int(altura * 0.9), 0.9)

    def desenhar(p: QPainter, agora: float, t0: list = []) -> None:  # noqa: B006 - guarda o inicio
        if not t0:
            t0.append(agora)
        t = agora - t0[0]
        # desenhado em 1600x900 e ajustado ao tamanho real do quadro
        escala = p.device().width() / largura
        p.save()
        p.scale(escala, escala)
        g = QLinearGradient(0, 0, largura, altura)
        g.setColorAt(0, QColor("#6a48f2"))
        g.setColorAt(0.6, QColor("#7c5cf7"))
        g.setColorAt(1, QColor("#9d86fb"))
        p.fillRect(0, 0, largura, altura, g)
        p.setOpacity(0.10)
        p.drawImage(int(largura * 0.58), int(altura * 0.05) - int(t * 6), fundo)
        p.setOpacity(1)
        entra = _ease(t / 0.6)
        dy = (1 - entra) * 24
        p.setOpacity(entra)
        # marca
        selo = QPainterPath()
        selo.addRoundedRect(QRectF(96, 80, 52, 52), 15, 15)
        p.fillPath(selo, QColor(255, 255, 255, 46))
        p.drawImage(107, 91, marca)
        p.setPen(QColor("#ffffff"))
        f = QFont(FONTE, 20)
        f.setWeight(QFont.Weight.ExtraBold)
        p.setFont(f)
        p.drawText(QRectF(164, 80, 600, 52), Qt.AlignmentFlag.AlignVCenter, "DumTech Hub")
        # icone do modulo
        caixa = QPainterPath()
        caixa.addRoundedRect(QRectF(96, altura * 0.36 + dy, 116, 116), 32, 32)
        p.fillPath(caixa, QColor(cor))
        p.setPen(QPen(QColor(255, 255, 255, 90), 2))
        p.drawPath(caixa)
        p.drawImage(118, int(altura * 0.36 + dy) + 22, simbolo)
        # textos
        f = QFont(FONTE, 15)
        f.setWeight(QFont.Weight.ExtraBold)
        f.setLetterSpacing(QFont.SpacingType.AbsoluteSpacing, 2.5)
        p.setFont(f)
        p.setPen(QColor(255, 255, 255, 215))
        p.drawText(QRectF(244, altura * 0.36 + dy, largura - 300, 36), Qt.AlignmentFlag.AlignVCenter, sobre.upper())
        # titulo longo ("Como lancar uma conta a pagar") diminui ate caber, em vez de sair do quadro
        tamanho = 54
        while True:
            f = QFont(FONTE, tamanho)
            f.setWeight(QFont.Weight.ExtraBold)
            f.setLetterSpacing(QFont.SpacingType.PercentageSpacing, 97)
            p.setFont(f)
            if tamanho <= 30 or p.fontMetrics().horizontalAdvance(titulo) <= largura - 340:
                break
            tamanho -= 2
        p.setPen(QColor("#ffffff"))
        p.drawText(QRectF(240, altura * 0.36 + 30 + dy, largura - 300, 100), Qt.AlignmentFlag.AlignVCenter, titulo)
        f = QFont(FONTE, 19)
        p.setFont(f)
        p.setPen(QColor(255, 255, 255, 225))
        p.drawText(QRectF(96, altura * 0.36 + 160 + dy, largura * 0.62, 120),
                   Qt.TextFlag.TextWordWrap, texto)
        p.setOpacity(1)
        # sai em fade para branco no fim
        sai = _ease((t - (duracao - 0.35)) / 0.35)
        if sair and sai > 0:
            p.fillRect(0, 0, largura, altura, QColor(246, 246, 249, int(255 * sai)))
        p.restore()

    return desenhar


# ================================================================== diretor
class Diretor:
    """Os gestos do roteiro: achar, apontar, clicar, digitar, legendar."""

    def __init__(self, gravador: Gravador) -> None:
        self.g = gravador
        self.calma = 1.0   # > 1: o cursor anda mais devagar

    # -------------------------------------------------------------- achar --
    def _janelas(self) -> list[QWidget]:
        modal = QApplication.activeModalWidget()
        if modal is not None:
            return [modal]
        return [w for w in QApplication.topLevelWidgets() if w.isVisible()]

    def _visivel(self, w: QWidget) -> bool:
        return w.isVisible() and w.width() > 2 and w.height() > 2 and w.window().isVisible()

    def botao(self, texto: str, dentro: QWidget | None = None, indice: int = 0) -> QAbstractButton:
        achados = []
        for raiz in ([dentro] if dentro else self._janelas()):
            for b in raiz.findChildren(QAbstractButton):
                if self._visivel(b) and _igual(b.text(), texto):
                    achados.append(b)
        if not achados:
            raise LookupError(f"botao nao encontrado: {texto!r}\n{self.o_que_tem()}")
        return achados[indice]

    def campo(self, rotulo: str, dentro: QWidget | None = None, indice: int = 0) -> QWidget:
        """O campo que vem logo depois do rotulo (QFormLayout ou rotulo em cima)."""
        entradas = (QLineEdit, QAbstractSpinBox, QComboBox, QTextEdit, QPlainTextEdit)
        achados = []
        for raiz in ([dentro] if dentro else self._janelas()):
            for lab in raiz.findChildren(QLabel):
                if not (self._visivel(lab) and _igual(lab.text().rstrip(" *:"), rotulo)):
                    continue
                if lab.buddy() is not None:
                    achados.append(lab.buddy())
                    continue
                pai = lab.parentWidget()
                achado = self._vizinho(pai.layout() if pai else None, lab, entradas)
                if achado is not None:
                    achados.append(achado)
        achados = [a for a in achados if a is not None]
        if not achados:
            raise LookupError(f"campo nao encontrado: {rotulo!r}\n{self.o_que_tem()}")
        return achados[indice]

    def _vizinho(self, layout, lab: QLabel, entradas) -> QWidget | None:
        """Procura o rotulo em todos os layouts aninhados e devolve o campo dele."""
        if layout is None:
            return None
        if isinstance(layout, QFormLayout):
            for linha in range(layout.rowCount()):
                item = layout.itemAt(linha, QFormLayout.ItemRole.LabelRole)
                if item and item.widget() is lab:
                    campo = layout.itemAt(linha, QFormLayout.ItemRole.FieldRole)
                    alvo = campo.widget() if campo.widget() else None
                    if alvo is None and campo.layout():
                        alvo = next((campo.layout().itemAt(i).widget() for i in range(campo.layout().count())
                                     if campo.layout().itemAt(i).widget()), None)
                    return self._primeira_entrada(alvo, entradas) if alvo else None
        depois = False
        for i in range(layout.count()):
            item = layout.itemAt(i)
            w = item.widget()
            if w is lab:
                depois = True
            elif depois and w is not None:
                return self._primeira_entrada(w, entradas)
            if item.layout() is not None:
                achado = self._vizinho(item.layout(), lab, entradas)
                if achado is not None:
                    return achado
        return None

    @staticmethod
    def _primeira_entrada(w: QWidget, tipos) -> QWidget | None:
        if isinstance(w, tipos):
            return w
        for filho in w.findChildren(QWidget):
            if isinstance(filho, tipos) and filho.isVisible():
                return filho
        return None

    def por_dica(self, dica: str) -> QLineEdit:
        """Campo pelo texto de exemplo (placeholder)."""
        for raiz in self._janelas():
            for c in raiz.findChildren(QLineEdit):
                if self._visivel(c) and _sem_acento(dica) in _sem_acento(c.placeholderText()):
                    return c
        raise LookupError(f"campo com dica {dica!r} nao encontrado\n{self.o_que_tem()}")

    def o_que_tem(self) -> str:
        """Para consertar roteiro: o que esta visivel agora."""
        linhas = []
        for raiz in self._janelas():
            linhas.append(f"[{type(raiz).__name__}]")
            linhas.append(" botoes: " + " | ".join(b.text().strip() for b in raiz.findChildren(QAbstractButton)
                                                    if self._visivel(b) and b.text().strip()))
            linhas.append(" rotulos: " + " | ".join(l.text().strip()[:30] for l in raiz.findChildren(QLabel)
                                                     if self._visivel(l) and l.text().strip())[:1500])
            linhas.append(" dicas: " + " | ".join(c.placeholderText() for c in raiz.findChildren(QLineEdit)
                                                   if self._visivel(c) and c.placeholderText()))
        return "\n".join(linhas)

    # ------------------------------------------------------------ gestos --
    def centro(self, w: QWidget, ancora: QPoint | None = None) -> QPointF:
        origem = self.g.janela.mapToGlobal(QPoint(0, 0))
        ponto = ancora if ancora is not None else w.rect().center()
        janela = w.window()
        if janela is self.g.janela:
            return QPointF(w.mapToGlobal(ponto) - origem)
        # dialogo (e a lista ou o menu de um dialogo): o gravador desenha em outro lugar,
        # as vezes menor - o cursor segue o desenho
        caixa, escala = self.g.lugar_da_janela(janela)
        dentro = w.mapTo(janela, ponto)
        return QPointF(caixa.x() + dentro.x() * escala, caixa.y() + dentro.y() * escala)

    def rotulo(self, texto: str) -> QLabel:
        """Um texto visivel na tela (para clicar num cartao, por exemplo)."""
        for raiz in self._janelas():
            for lab in raiz.findChildren(QLabel):
                if self._visivel(lab) and _igual(lab.text(), texto):
                    return lab
        raise LookupError(f"texto {texto!r} nao encontrado\n" + self.o_que_tem())

    def apontar(self, w: QWidget, ancora: QPoint | None = None, dur: float = 0.7, zoom: bool = True):
        """Leva o cursor ate `w`. No video em pe a camera vai junto e fecha nele (`zoom`); sem
        zoom ela fica onde esta (a tela toda, ao trocar de modulo)."""
        alvo = self.centro(w, ancora)
        if zoom:
            self.g.foco, self.g.foco_n, self.g.panorama = [(w, self._foco_de(w, ancora))], self.g.foco_n + 1, False
        distancia = math.hypot(alvo.x() - self.g.cursor.x(), alvo.y() - self.g.cursor.y())
        dur = min(dur, 0.25 + distancia / 1400) * self.calma
        self.g.mover_para(alvo, dur)
        self.g.cursor = alvo
        yield int(dur * 1000) + 120

    @staticmethod
    def _foco_de(w: QWidget, ancora: QPoint | None) -> QRectF:
        """O pedaco de `w` que a camera do video em pe precisa mostrar."""
        if ancora is not None:   # uma linha de tabela, um item de lista
            return QRectF(ancora.x() - 110, ancora.y() - 16, 220, 32)
        if isinstance(w, QLineEdit):   # campo largo: o que importa e o texto, no comeco
            texto = max(w.text(), w.placeholderText(), key=len)
            return QRectF(0, 0, min(w.width(), w.fontMetrics().horizontalAdvance(texto) + 60), w.height())
        return QRectF(w.rect())

    def _grupo(self, alvos) -> list[tuple[QWidget, QRectF]]:
        """Widget inteiro, ou (widget, ponto) - uma linha de tabela, de `linha_da_tabela`."""
        return [(a[0], self._foco_de(a[0], a[1])) if isinstance(a, tuple) else (a, QRectF(a.rect()))
                for a in alvos]

    def mostrar(self, *alvos, espera: int = 0):
        """Video em pe: leva a camera ate estes widgets, sem mexer o cursor."""
        self.g.foco, self.g.foco_n, self.g.panorama = self._grupo(alvos), self.g.foco_n + 1, False
        yield espera

    def tela_toda(self, espera: int = 0):
        """Video em pe: a camera abre ate mostrar a tela inteira do Hub (ate o proximo zoom)."""
        self.g.panorama, self.g._alvo_hub = True, None
        yield espera

    def clicar(self, w: QWidget, ancora: QPoint | None = None, espera: int = 650, direito: bool = False,
               zoom: bool = True, fundir: bool = False):
        """`fundir`: o clique troca a tela inteira (modulo, aba) - no video ela muda numa fusao."""
        yield from self.apontar(w, ancora, zoom=zoom)
        self.g.marcar_clique()
        botao = Qt.MouseButton.RightButton if direito else Qt.MouseButton.LeftButton
        ponto = ancora if ancora is not None else w.rect().center()

        def clica() -> None:
            # clicar fora de uma lista aberta fecha a lista; o QTest entrega o clique direto
            # no widget e ela ficaria parada no video - fecha aqui, como o mouse de verdade
            for janela in QApplication.topLevelWidgets():
                if janela.isVisible() and janela.windowType() == Qt.WindowType.Popup and janela is not w.window():
                    janela.hide()
            if fundir:
                self.g.fundir()
            QTest.mouseClick(w, botao, Qt.KeyboardModifier.NoModifier, ponto)
        QTimer.singleShot(0, clica)
        yield espera

    def digitar(self, w: QWidget, texto: str, por_segundo: float = 16, limpar: bool = True, espera: int = 350):
        yield from self.clicar(w, espera=250)
        if limpar:
            if isinstance(w, QAbstractSpinBox):
                QTimer.singleShot(0, w.selectAll)
            elif hasattr(w, "clear") and not isinstance(w, QComboBox):
                QTimer.singleShot(0, w.clear)
            yield 60
        # combo editavel recebe no campo de texto dele; spinbox repassa sozinho. O campo do
        # combo e pego de novo a cada letra: no Hub inteiro o Qt as vezes troca esse objeto
        # no meio da digitacao e a letra iria para um campo que nao existe mais.
        pai = w.parentWidget()
        combo = w if isinstance(w, QComboBox) else (pai if isinstance(pai, QComboBox) else None)

        def alvo() -> QWidget:
            return combo.lineEdit() if combo is not None and combo.isEditable() else w

        for letra in texto:
            QTimer.singleShot(0, lambda c=letra: _tecla_de_texto(alvo(), c))
            yield int(1000 / por_segundo)
        yield espera

    def tecla(self, w: QWidget, tecla, espera: int = 500):
        QTimer.singleShot(0, lambda: QTest.keyClick(w, tecla))
        yield espera

    def dizer(self, texto: str) -> None:
        self.g.dizer(texto)

    def clicar_sugestao(self, linha: int = 0, espera: int = 900):
        """Clica numa linha da lista de sugestao (a do catalogo ou a do autocompletar)."""
        from PySide6.QtWidgets import QAbstractItemView
        candidatas = [w for raiz in self._janelas() for w in raiz.findChildren(QAbstractItemView)
                      if w.objectName() == "BuscaCatalogo" and self._visivel(w)]
        candidatas += [w for w in QApplication.topLevelWidgets() if isinstance(w, QAbstractItemView) and w.isVisible()]
        if not candidatas:
            raise LookupError("nenhuma lista de sugestao aberta\n" + self.o_que_tem())
        lista = candidatas[0]
        ponto = lista.visualRect(lista.model().index(linha, 0)).center()
        yield from self.clicar(lista.viewport(), ponto, espera=espera)

    def tem_dialogo(self) -> bool:
        return QApplication.activeModalWidget() is not None

    def fechar_dialogo(self, aceitar: bool = False):
        modal = QApplication.activeModalWidget()
        if modal is not None:
            QTimer.singleShot(0, modal.accept if aceitar else modal.reject)
        yield 700

    def dialogo(self) -> QWidget:
        """O formulario aberto agora (para usar os campos dele pelo nome)."""
        modal = QApplication.activeModalWidget()
        if modal is None:
            raise LookupError("nenhum dialogo aberto\n" + self.o_que_tem())
        return modal

    def escolher(self, combo: QComboBox, texto: str, espera: int = 500):
        """Abre a lista, mostra, e escolhe a opcao."""
        indice = next((i for i in range(combo.count()) if _igual(combo.itemText(i), texto)), -1)
        if indice < 0:
            raise LookupError(f"opcao {texto!r} nao existe: {[combo.itemText(i) for i in range(combo.count())]}")
        yield from self.clicar(combo, espera=900)

        def escolhe() -> None:
            combo.setCurrentIndex(indice)
            combo.hidePopup()
        QTimer.singleShot(0, escolhe)
        yield espera

    def linha_da_tabela(self, texto: str):
        """(viewport, ponto) da primeira linha visivel que tem `texto`."""
        from PySide6.QtCore import QModelIndex
        from PySide6.QtWidgets import QAbstractItemView
        for raiz in self._janelas():
            for vista in raiz.findChildren(QAbstractItemView):
                modelo = vista.model()
                if not self._visivel(vista) or modelo is None:
                    continue
                for linha in range(modelo.rowCount(QModelIndex())):
                    for coluna in range(modelo.columnCount(QModelIndex())):
                        indice = modelo.index(linha, coluna)
                        if _sem_acento(texto) in _sem_acento(str(modelo.data(indice) or "")):
                            vista.scrollTo(indice)
                            return vista.viewport(), vista.visualRect(indice).center()
        raise LookupError(f"linha {texto!r} nao encontrada\n" + self.o_que_tem())

    def clicar_linha(self, texto: str, espera: int = 700, duplo: bool = False, direito: bool = False):
        vista, ponto = self.linha_da_tabela(texto)
        yield from self.clicar(vista, ponto, espera=150 if duplo else espera, direito=direito)
        if duplo:
            QTimer.singleShot(0, lambda: QTest.mouseDClick(vista, Qt.MouseButton.LeftButton,
                                                           Qt.KeyboardModifier.NoModifier, ponto))
            yield espera

    def clicar_acao(self, menu: QMenu, texto: str, espera: int = 800):
        """Clica num item de menu (menu de contexto ou menu da empresa)."""
        acao = next((a for a in menu.actions() if _igual(a.text(), texto)), None)
        if acao is None:
            raise LookupError(f"menu sem {texto!r}: {[a.text() for a in menu.actions()]}")
        ponto = menu.actionGeometry(acao).center()
        yield from self.apontar(menu, ponto)
        self.g.marcar_clique()
        QTimer.singleShot(0, acao.trigger)
        QTimer.singleShot(0, menu.close)
        yield espera

    def menu_aberto(self) -> QMenu:
        for w in QApplication.topLevelWidgets():
            if isinstance(w, QMenu) and w.isVisible():
                return w
        raise LookupError("nenhum menu aberto")

    def rolar_ate(self, w: QWidget):
        """Garante que o widget esteja na tela (dentro de area de rolagem)."""
        from PySide6.QtWidgets import QScrollArea
        pai = w.parentWidget()
        while pai is not None:
            if isinstance(pai, QScrollArea):
                QTimer.singleShot(0, lambda a=pai: a.ensureWidgetVisible(w, 40, 80))
                break
            pai = pai.parentWidget()
        yield 300

    def cartao(self, desenhar, duracao: float, manter: bool = False):
        """Tela cheia por `duracao`. `manter`: fica ate o fim (o encerramento)."""
        self.g.cartao = desenhar
        yield int(duracao * 1000)
        if not manter:
            self.g.cartao = None


def rodar(roteiro, gravador: Gravador, app: QApplication) -> None:
    """Toca o gerador passo a passo, sem nunca reentrar nele."""
    erros: list[BaseException] = []

    def passo() -> None:
        try:
            espera = next(roteiro)
        except StopIteration:
            gravador.depois(400, fim)
            return
        except BaseException as erro:  # noqa: BLE001 - o video fecha e o erro aparece
            erros.append(erro)
            QTimer.singleShot(0, fim)
            return
        if os.environ.get("VIDEO_PASSOS"):  # para achar onde um roteiro para
            gen, cadeia = roteiro, []
            while gen is not None and hasattr(gen, "gi_frame"):
                cadeia.append(f"{gen.gi_code.co_name}:{gen.gi_frame.f_lineno if gen.gi_frame else '?'}")
                gen = getattr(gen, "gi_yieldfrom", None)
            print("passo " + " > ".join(cadeia), flush=True)
        gravador.depois(int(espera or 0), passo)

    def fim() -> None:
        gravador.terminar()
        # fecha dialogos que tenham ficado abertos (o exec() deles segura o laco)
        for w in QApplication.topLevelWidgets():
            if isinstance(w, QDialog) and w.isVisible():
                w.reject()
        app.exit(0)

    gravador.comecar()
    QTimer.singleShot(0, passo)
    app.exec()
    if erros:
        raise erros[0]

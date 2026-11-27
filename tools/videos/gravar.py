"""Grava os videos de demonstracao do DumTech Hub (o programa de verdade, rodando).

    .venv\\Scripts\\python tools\\videos\\gravar.py              -> todos
    .venv\\Scripts\\python tools\\videos\\gravar.py hub vendas   -> so estes
    .venv\\Scripts\\python tools\\videos\\gravar.py --loja mercado -> outra loja (ver LOJAS)
    .venv\\Scripts\\python tools\\videos\\gravar.py --loja ml      -> o Clips do Mercado Livre (em pe)
    ... --sem-legenda                                             -> quadro sem a legenda

Saida: build\videos\<nome>.mp4 (Hub gravado em 1280x720, entregue em 1920x1080, H.264).

Precisa do ffmpeg: o do PATH, o da variavel FFMPEG, ou o do pacote
`imageio-ffmpeg` (pip install imageio-ffmpeg - nao e dependencia do Hub).
Cada video roda num Hub novo, com a empresa de demonstracao de semente.py.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[2]
SAIDA = RAIZ / "build" / "videos"
LARGURA, ALTURA = 1280, 720

#: loja -> (modulo da semente, modulo dos roteiros, subpasta de build\videos).
#: Se a semente tiver MODULOS, o video so libera esses na licenca local.
LOJAS = {
    "conecta": ("semente", "roteiros", ""),
    # um video curto por tarefa, leve para o site (catalogo "Passo a passo")
    "passo": ("semente", "roteiros_passo", "passo-a-passo"),
    "mercado": ("semente_mercado", "roteiros_mercado", "mercado-e-cia"),
    "beauty": ("semente_beauty", "roteiros_beauty", "beauty-e-cia"),
    # o anuncio do Mercado Livre (Clips): em pe 9:16, ate 60 s, sem legenda
    "ml": ("semente_ml", "roteiros_ml", "mercado-livre"),
}
#: lojas gravadas em pe (Clips), com a camera seguindo a acao
VERTICAIS = {"ml"}


def achar_ffmpeg() -> str:
    if os.environ.get("FFMPEG"):
        return os.environ["FFMPEG"]
    if shutil.which("ffmpeg"):
        return shutil.which("ffmpeg")
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        sys.exit("Falta o ffmpeg: instale (winget install ffmpeg) ou `pip install imageio-ffmpeg`.")


def gravar_um(loja: str, nome: str, ffmpeg: str) -> Path:
    """Um video = um processo novo (Hub limpo, dados de demonstracao frescos)."""
    saida = SAIDA / LOJAS[loja][2]
    saida.mkdir(parents=True, exist_ok=True)
    destino = saida / f"{nome}.mp4"
    env = {**os.environ, "DUMTECH_DATA_DIR": tempfile.mkdtemp(prefix="dumtech-video-"),
           "QT_QPA_PLATFORM": "offscreen", "DUMTECH_LICENCA_LOCAL": "1", "FFMPEG": ffmpeg,
           "PYTHONPATH": os.pathsep.join([str(RAIZ / "src"), str(Path(__file__).parent)])}
    if loja == "passo":
        env["VIDEO_WEB"] = "1"
    if loja in VERTICAIS:
        env["VIDEO_VERTICAL"] = "1"
    subprocess.run([sys.executable, str(Path(__file__)), "--dentro", loja, nome, str(destino)], env=env, check=True)
    return destino


def dentro(loja: str, nome: str, destino: str) -> None:
    """Roda DENTRO do processo filho: monta o Hub e toca o roteiro."""
    import importlib

    from PySide6.QtWidgets import QApplication

    app = QApplication([])
    from dumtech.core.config import Settings
    from dumtech.core.paths import get_paths
    from dumtech.hub.main_window import HubWindow
    from dumtech.ui.theme import MODO_CLARO, ThemeManager, carregar_fontes

    semente = importlib.import_module(LOJAS[loja][0])
    roteiros = importlib.import_module(LOJAS[loja][1])
    from gravador import Diretor, Gravador, rodar

    carregar_fontes()
    ajustes = Settings()
    ajustes.set("conta", "concluido", True)
    # o "O que mudou para voce" abriria por cima do video na primeira abertura
    from dumtech import __version__
    ajustes.set("novidades", "vista", __version__)
    ajustes.set("empresa", "nome", semente.EMPRESA)
    ajustes.set("empresa", "cidade", getattr(semente, "CIDADE", "Santo André"))
    ajustes.save()
    semente.semear(get_paths())
    if getattr(semente, "MODULOS", None):
        from dumtech.core.licensing import LOCAL_KEY, LicenseService, LocalLicenseGateway, machine_id
        LicenseService().save(LocalLicenseGateway(tuple(semente.MODULOS)).fetch(LOCAL_KEY, machine_id()))

    tema = ThemeManager(app, MODO_CLARO)
    hub = HubWindow(settings=ajustes, theme=tema)
    hub.celular_service = roteiros.CelularDeMentira()
    if hasattr(roteiros, "ServidorDeMentira"):  # o link de agendamento no video
        hub.servidor = hub.launcher.servidor = roteiros.ServidorDeMentira()
    hub._tarefas_de_rede = lambda *a, **k: None  # video nao fala com servidor
    hub.conferir_versao = lambda *a, **k: None
    hub.resize(LARGURA, ALTURA)
    hub.show()
    app.processEvents()

    gravador = Gravador(hub, destino, os.environ["FFMPEG"])
    diretor = Diretor(gravador)
    rodar(roteiros.ROTEIROS[nome](diretor, hub), gravador, app)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--dentro":
        dentro(sys.argv[2], sys.argv[3], sys.argv[4])
        sys.exit(0)
    sys.path.insert(0, str(Path(__file__).parent))
    import importlib

    args = sys.argv[1:]
    if "--sem-legenda" in args:   # o quadro sai limpo (a lista de passos do site continua saindo)
        args.remove("--sem-legenda")
        os.environ["VIDEO_SEM_LEGENDA"] = "1"
    loja = "conecta"
    if "--loja" in args:
        i = args.index("--loja")
        loja = args[i + 1] if i + 1 < len(args) else ""
        del args[i:i + 2]
    if loja not in LOJAS:
        sys.exit(f"loja desconhecida: {loja!r} (tem: {', '.join(LOJAS)})")
    roteiros = importlib.import_module(LOJAS[loja][1])

    pedidos = args or list(roteiros.ROTEIROS)
    ffmpeg = achar_ffmpeg()
    falharam = []
    for nome in pedidos:
        print(f"gravando {nome}...", flush=True)
        try:
            print("  ->", gravar_um(loja, nome, ffmpeg), flush=True)
        except subprocess.CalledProcessError:
            falharam.append(nome)
    if falharam:
        sys.exit(f"falharam: {', '.join(falharam)}")

# Vídeos de demonstração do DumTech Hub

Os vídeos são **o Hub de verdade rodando**: um roteiro abre o programa, move o
cursor, digita, clica, cadastra um item — e cada quadro vira MP4 com legenda.
Quando a interface mudar, é só gravar de novo.

```powershell
pip install imageio-ffmpeg            # uma vez (ou tenha o ffmpeg no PATH)
.venv\Scripts\python tools\videos\gravar.py              # os 8 vídeos
.venv\Scripts\python tools\videos\gravar.py vendas hub   # só estes
```

Saída: `build\videos\<nome>.mp4` — Full HD (1920×1080), H.264, sem áudio.
O Hub é gravado numa janela de notebook (1280×720) para tudo aparecer grande.

| Arquivo | O que mostra |
|---|---|
| `hub.mp4` | Visão geral: Início, as abas dos 7 módulos, Ctrl+K, tema escuro, celular |
| `vendas.mp4` | Balcão: bipar, sugestão do estoque, cliente, receber com troco, painel e caixa |
| `estoque.mp4` | Cadastrar produto, busca, entradas, painel |
| `financeiro.mp4` | Fluxo, painel, novo lançamento, receber uma conta, contas |
| `ordens.mp4` | Bancada, nova ordem com peça e serviço, avançar etapa, painel |
| `orcamentos.mp4` | Funil, nova proposta com itens, enviar, aprovar |
| `clientes.mp4` | Painel, novo cliente com CEP que preenche o endereço, ficha |
| `agenda.mp4` | Semana hora a hora, novo compromisso, lista |

## Outras lojas

```powershell
.venv\Scripts\python tools\videos\gravar.py --loja mercado   # hub, estoque, vendas, financeiro
.venv\Scripts\python tools\videos\gravar.py --loja beauty    # hub, clientes, agenda
```

| Loja | Módulos | Saída | Dados / roteiros |
|---|---|---|---|
| **Mercado & Cia** (mercadinho) | Estoque, Vendas, Financeiro | `build\videos\mercado-e-cia\` | `semente_mercado.py` / `roteiros_mercado.py` |
| **Beauty & Cia** (salão) | Clientes, Agenda | `build\videos\beauty-e-cia\` | `semente_beauty.py` / `roteiros_beauty.py` |

### Mercado Livre (Clips, em pé)

```powershell
.venv\Scripts\python tools\videos\gravar.py --loja ml   # build\videos\mercado-livre\pequena-empresa.mp4
```

O anúncio "pequena empresa" (Vendas, Estoque, Financeiro e Clientes), no formato do Clips:
**1080×1920 (9:16), ~57 s, sem legenda** (o Clips aceita de 10 a 60 s, um produto, sem preço
nem link). O Hub continua gravado em 1280×720 e aparece inteiro ou em pedaços, com zoom
(`VIDEO_VERTICAL`, em `gravador.py`). Em cima, a marca e a fileira de módulos, que acende o da
vez; a faixa de baixo fica livre porque o Clips põe o anúncio ali.
Roteiro: `roteiros_ml.py` · dados: `semente_ml.py`.

**Como uma aula, sem corte seco.** Cada módulo começa com a tela toda; o cursor vai até o módulo
no Hub e clica, e a tela nova entra numa fusão. Depois a câmera acompanha o cursor e fecha o zoom
no item da vez. Cada ida da câmera dura de 0,6 a 1,1 s, com saída e chegada suaves (indo longe,
ela abre um pouco no caminho). Nada pisca: diálogo, aba e cartão de abertura entram e saem em fusão.
A tela do Hub é fotografada em dobro (letra nítida no zoom), e o relógio é o do próprio vídeo:
30 quadros por segundo lisos, mesmo que um quadro demore para ficar pronto.

**Nenhuma letra cortada** (`camera.py`): a câmera sabe onde há texto na janela (rótulos, botões,
o texto dos campos, células, abas, o que o Hub desenha) e escolhe para cada item um plano cuja
borda não passa no meio de nenhum. Se o texto cortado está longe do que importa, o plano encolhe
na altura; se está na mesma linha, ele alarga (o zoom diminui um pouco). A ida termina exatamente
nesse plano e para ali. No roteiro:

- cada gesto (`d.clicar`, `d.digitar`...) leva a câmera junto; `zoom=False` deixa ela onde está;
- `d.mostrar(widget, ...)` leva a câmera até esses widgets sem mexer o cursor (aceita
  `d.linha_da_tabela(...)`);
- `d.tela_toda()` abre a câmera até a tela inteira (até o próximo gesto com zoom);
- `d.clicar(..., fundir=True)` para o clique que troca a tela inteira (módulo, aba);
- `d.calma` deixa o cursor mais devagar (1,4 no anúncio).

Com `$env:VIDEO_PASSOS=1`, a gravação confere cada plano onde a câmera para e avisa se algum
corta texto.

Qualquer loja sai sem legenda com `--sem-legenda` (a lista de passos do site continua saindo).

A lista de lojas fica em `LOJAS`, no `gravar.py`. Uma semente com `MODULOS` limita o que
a licença local do vídeo libera.

## Peças

- `semente.py` — a empresa de demonstração (assistência técnica com loja).
  Nada é gravado no seu Hub: cada vídeo usa uma pasta de dados temporária.
- `roteiros.py` — o passo a passo de cada vídeo (legenda + gestos).
- `gravador.py` — o motor: fotografa a janela, cola diálogos e menus por
  cima, desenha cursor/clique/legenda e manda para o ffmpeg.
- `gravar.py` — prepara um Hub limpo por vídeo e roda o roteiro.

## Quando um roteiro quebra

A mensagem de erro lista o que está visível na tela (botões, rótulos e
campos) — normalmente um botão mudou de nome. Para ver em que linha parou:
`$env:VIDEO_PASSOS=1` antes de gravar.

Armadilhas já resolvidas: o `QTest` derruba o processo com letra acentuada
(por isso `_tecla_de_texto`); Esc dentro de formulário fecha o formulário;
diálogo mais alto que 720 px é encolhido no vídeo, e o cursor acompanha.

O vídeo não fala com o servidor da DumTech (licença local, celular de mentira).

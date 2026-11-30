"""O que mudou nesta versao - contado uma vez, e so para quem usa o que mudou.

POR QUE EXISTE
    A atualizacao chega, o Hub reabre e a pessoa nao sabe que o defeito que ela
    reclamou foi resolvido. Entao, na primeira abertura depois de atualizar,
    o Hub mostra o que mudou e um "OK, entendi".

AS REGRAS
    * cada mudanca pertence a um modulo (`app_id`). Quem nao tem o modulo nao
      ve o aviso dela - e, sem nada que lhe diga respeito, nao ve aviso nenhum;
    * aparece uma vez: o que ja foi contado nao volta (`marcar_vista`);
    * quem pulou versoes ve tudo o que perdeu, numa janela so;
    * quem acabou de instalar nao tem "antes": nao ve novidade de nada.

O texto mora aqui, no codigo, e nao no servidor: chega junto com a versao,
funciona sem internet e nao depende de ninguem lembrar de cadastrar.

TELAS NOVAS
    A aba de uma tela nova ganha a etiqueta "Novo" ate a pessoa abrir a tela
    uma vez (`TELAS_NOVAS`). Nao precisa de janela nem de versao com aviso:
    serve tambem para a atualizacao silenciosa.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

from .versao import mais_nova, numeros

#: secao das preferencias onde fica a ultima versao ja contada
SECAO = "novidades"


@dataclass(frozen=True)
class Novidade:
    """Uma mudanca que o cliente percebe."""

    #: modulo da mudanca ("vendas", "agenda"...); vazio = vale para todos
    app_id: str
    titulo: str
    texto: str = ""


#: versao -> o que mudou. So entra o que o cliente PERCEBE: correcao interna
#: nao vira aviso. Escreva como quem explica no balcao, sem termo tecnico.
VERSOES: dict[str, tuple[Novidade, ...]] = {
    "1.15.1": (
        Novidade(
            "", "Cancelar a assinatura, sem burocracia",
            "Na tela Licença agora tem o botão Cancelar assinatura. Ele abre a página da DumTech: "
            "você confirma pelo seu e-mail e pronto. O programa continua funcionando até o fim do "
            "mês que você já pagou, e os seus dados nunca se perdem.",
        ),
    ),
    "1.15.0": (
        Novidade(
            "", "Módulos agora vêm no plano",
            "Cada módulo faz parte de um plano. Na tela Licença, o que já é seu aparece como "
            "Liberado, e o que ainda não está no seu plano mostra o botão Fazer upgrade: ele abre "
            "os planos já com um que inclui aquele módulo. O teste grátis agora é do plano "
            "completo, e não mais de um módulo por vez.",
        ),
    ),
    "1.14.0": (
        Novidade(
            "", "Upgrade de plano e tutoriais em vídeo",
            "O botão Adquirir novo produto agora se chama Upgrade de plano: ele abre os planos já "
            "sabendo quem você é, com o seu plano marcado. E o novo botão Tutoriais em vídeo, no "
            "Início e na tela Sobre, mostra cada tarefa do programa em vídeos curtos, do começo ao fim.",
        ),
    ),
    "1.13.1": (
        Novidade(
            "vendas", "Fechamento de caixa que confere na hora",
            "Ao fechar o caixa, o aviso muda enquanto você digita o dinheiro contado: mostra "
            "na hora se confere, se está sobrando ou se está faltando. Antes ele só mudava "
            "depois de sair do campo e dizia \"faltando\" mesmo com o valor certo. O esperado "
            "na gaveta também já inclui o dinheiro de ordem de serviço e do Financeiro que "
            "entrou com a tela do Caixa aberta.",
        ),
    ),
    "1.13.0": (
        Novidade(
            "vendas", "Receba só uma parte da venda a prazo",
            "Em Vendas, escolha a venda pendente e clique em Receber. Digite só o que o cliente "
            "pagou agora (por exemplo, R$ 100,00 de uma conta de R$ 150,00) e clique em Receber "
            "parte. O resto continua em aberto, na venda e no Financeiro, até ele voltar.",
        ),
        Novidade(
            "vendas", "Parcelado com entrada",
            "Ao escolher Parcelado, informe a entrada que o cliente paga hoje e de que jeito. "
            "Exemplo: R$ 300,00 de entrada em dinheiro e mais 3 parcelas de R$ 350,00. O Hub faz "
            "a conta, e cada parcela vira uma conta a receber no Financeiro.",
        ),
        Novidade(
            "vendas", "Pix é Pix, dinheiro é dinheiro",
            "Pagou de mais de um jeito? Lance cada forma separada, como R$ 100,00 no Pix e "
            "R$ 50,00 em dinheiro. No Caixa, só o dinheiro conta para a gaveta, e o Pix aparece "
            "separado no fechamento. Vale também quando a conta é recebida aos poucos.",
        ),
        Novidade(
            "", "Comprovante inteiro na impressora térmica",
            "O comprovante e o fechamento de caixa saem do tamanho certo na bobina de 58 mm ou de "
            "80 mm, com os valores da direita aparecendo por inteiro.",
        ),
        Novidade(
            "", "Janelas sempre inteiras na tela",
            "As janelas se ajustam sozinhas ao que mostram. Ao escolher Pix ou Parcelado, por "
            "exemplo, elas crescem para os dois lados, continuam no meio da tela e os botões de "
            "confirmar ficam sempre à vista.",
        ),
    ),
    "1.12.1": (
        Novidade(
            "financeiro", "Transferência errada tem volta",
            "Em Contas bancárias, escolha a linha em Transferências e ajustes e clique em "
            "Desfazer: o dinheiro volta para a conta de onde saiu. E o novo Ajustar saldo deixa "
            "a conta com o valor de verdade (ou zerada), sem mexer no resultado do mês.",
        ),
    ),
    "1.11.1": (
        Novidade(
            "vendas", "Receber no Balcão sem erro",
            "Se o Receber do Balcão mostrou uma mensagem de erro, isso foi corrigido: a venda "
            "fecha normalmente e guarda o vendedor escolhido.",
        ),
    ),
    "1.11.0": (
        Novidade(
            "", "Cada pessoa da loja com a sua conta",
            "Crie a conta de administrador com o login e a senha que quiser. Depois é só cadastrar "
            "a equipe: cada um entra com o próprio acesso, e o Hub continua funcionando sem internet.",
        ),
        Novidade(
            "", "Você decide o que cada um vê",
            "Marque os módulos e os avisos de cada funcionário. Licença, Backup, Configurações e "
            "Ver no celular ficam só com quem é administrador.",
        ),
        Novidade(
            "", "Senha esquecida tem volta",
            "No login, use Esqueci minha senha: o código chega no seu e-mail. Funcionário sem "
            "e-mail pede ao administrador, que redefine em Usuários e acessos.",
        ),
        Novidade(
            "", "Os computadores da chave na sua mão",
            "Em Usuários e acessos você vê quais computadores usam a chave, dá nome a cada um e "
            "libera a vaga de um que parou de funcionar.",
        ),
    ),
    "1.10.0": (
        Novidade(
            "", "Ache qualquer coisa em um lugar só",
            "Aperte Ctrl+K e digite pelo menos 3 letras: o Hub procura vendas, ordens, propostas, "
            "contas, compromissos e produtos, em todos os módulos.",
        ),
        Novidade(
            "", "Cópia de segurança mais confiável",
            "A cópia automática agora vai também para a pasta que você escolheu e avisa quando "
            "falha. Restaurar é tudo ou nada: se algo der errado, seus dados ficam como estavam.",
        ),
        Novidade(
            "", "Licença vencida não prende seus dados",
            "Módulo fora da licença abre só para consulta: você vê e exporta tudo o que já "
            "lançou, só não grava nada novo. As listas agora têm o botão Exportar.",
        ),
        Novidade(
            "vendas", "Caixa certo, com troco e recebimentos",
            "O troco não aparece mais como dinheiro a mais na conferência do Caixa. Dinheiro "
            "recebido por ordem de serviço ou conta do Financeiro entra na gaveta, e a sangria "
            "pergunta para onde o dinheiro foi.",
        ),
        Novidade(
            "vendas", "Venda a prazo com vencimento",
            "Venda a prazo agora pede o cliente e já sugere o vencimento para 30 dias, que você "
            "pode trocar. O Balcão avisa quando o cliente está devendo.",
        ),
        Novidade(
            "vendas", "Veja o lucro de verdade",
            "A nova aba Resultado mostra custo, lucro, margem e comissão por vendedor. Cada venda "
            "guarda o custo do dia. Venda paga agora muda só cliente e observações: para mudar "
            "item ou valor, use Devolução ou cancele e lance de novo.",
        ),
        Novidade(
            "financeiro", "Receber aqui fecha a venda e a ordem",
            "Conta recebida no Financeiro agora quita a venda ou a ordem ligada a ela, e estornar "
            "reabre. A nova aba Resultado mostra receitas, despesas e o que sobrou em cada mês.",
        ),
        Novidade(
            "ordens", "Checklist, fotos e assinatura na ordem",
            "Cada ordem agora tem lista de tarefas, fotos do equipamento e assinatura do cliente "
            "na tela. Cancelar a ordem devolve as peças ao estoque e cancela a conta junto.",
        ),
        Novidade(
            "orcamentos", "Proposta aprovada vira conta a receber",
            "Ao gerar a venda ou a ordem, o valor já aparece no Financeiro. Sem esses módulos, a "
            "conta nasce na aprovação. Gerar a mesma proposta duas vezes agora pede confirmação.",
        ),
        Novidade(
            "agenda", "Agenda de vários profissionais",
            "Cada compromisso pode ter um profissional, e o conflito de horário vale por pessoa. "
            "Dá para marcar quem faltou, registrar sinal e transformar o atendimento em venda ou "
            "ordem. Reserva feita pelo link agora chega por e-mail e no celular.",
        ),
        Novidade(
            "estoque", "Tamanho, cor, lote e validade",
            "Crie as variações de um produto de uma vez e controle lote e validade na entrada: a "
            "saída usa primeiro o que vence antes, e o painel avisa o que está vencendo.",
        ),
        Novidade(
            "estoque", "Compras e fornecedores",
            "Cadastre fornecedores, faça o pedido de compra e dê entrada quando chegar. Nota "
            "parcelada vira boletos no Financeiro. A planilha agora entende valores como 1.500 e "
            "o mesmo produto em várias linhas da nota soma certo.",
        ),
        Novidade(
            "clientes", "A ficha conta tudo do cliente",
            "A ficha agora mostra compras, ordens, contas e agenda num histórico só, e avisa "
            "quanto o cliente deve. Parceiros ganharam comissão, com lançamento no Financeiro.",
        ),
    ),
    "1.9.0": (
        Novidade(
            "vendas", "Venda que se repete agora é no Lançar venda",
            "Ao lançar a venda, marque Repetir e escolha de quanto em quanto tempo. Ela é a "
            "primeira, e as próximas aparecem sozinhas, pendentes. A aba Recorrentes saiu do "
            "menu: para pausar ou mudar o que já existe, use o botão Recorrentes na lista de "
            "Vendas.",
        ),
        Novidade(
            "ordens", "Serviço que se repete agora é na Nova OS",
            "Ao abrir a ordem, marque Repetir e escolha de quanto em quanto tempo. Ela é a "
            "primeira, e as próximas abrem sozinhas no Quadro. A aba Recorrentes saiu do "
            "menu: para pausar ou mudar o que já existe, use o botão Recorrentes na lista de "
            "Ordens de Serviço. A lista e o histórico da ordem agora começam pelo mais recente.",
        ),
        Novidade(
            "financeiro", "Lançamentos com o mais recente primeiro",
            "A lista e as baixas agora começam pelo mais recente, e a conta que vence mais "
            "para a frente aparece em cima. Para ver o que vence primeiro, use o filtro "
            "Em aberto.",
        ),
    ),
    "1.8.0": (
        Novidade(
            "vendas", "Venda parcelada: uma venda, uma conta por mês",
            "Na forma de pagamento, escolha Parcelado e diga em quantas vezes (12 meses, "
            "por exemplo). Cada parcela vira uma conta a receber no Financeiro, com o "
            "vencimento do mês dela. É só dar baixa quando o cliente pagar.",
        ),
        Novidade(
            "vendas", "Venda cancelada agora aparece no Financeiro",
            "Cancelou uma venda, o valor sai das contas e a linha fica marcada como "
            "Cancelado, com o motivo. Os painéis mostram quanto foi cancelado. As vendas "
            "que você já tinha cancelado foram acertadas sozinhas.",
        ),
        Novidade(
            "vendas", "Devolução também chega ao Financeiro",
            "O valor devolvido entra como saída no dia da devolução. A venda que ainda "
            "não foi paga é resolvida no botão Cancelar venda, e cancelar pela edição da "
            "venda deixou de existir: agora é sempre pelo botão, com o motivo.",
        ),
        Novidade(
            "financeiro", "Saldo disponível acompanha as vendas",
            "A partir de agora, venda recebida soma no saldo da conta. O que entrou "
            "antes desta versão não muda: se precisar, acerte em Contas bancárias, no "
            "saldo inicial.",
        ),
    ),
    "1.7.0": (
        Novidade(
            "clientes", "Parceiros: quem indica clientes para você",
            "Na nova aba Parceiros do Clientes, cadastre quem manda cliente para a loja. "
            "No cadastro do cliente, escolha em \"Indicado por\" e veja quantos clientes "
            "cada parceiro já indicou.",
        ),
        Novidade(
            "estoque", "Estoque: produtos para reposição",
            "No Painel, clique em Produtos para reposição para ver o que está zerado e o "
            "que está abaixo do mínimo, com a quantidade sugerida, o fornecedor e a última "
            "reposição - e registre a entrada ali mesmo. O valor do estoque agora mostra a "
            "participação de cada produto.",
        ),
        Novidade(
            "financeiro", "Financeiro mais claro",
            "O Fluxo de caixa mostra primeiro o que já entrou e já saiu no mês, e o saldo "
            "projetado diz o período. A Visão geral traz o resultado financeiro do mês, e "
            "as abas ganharam nomes novos: Fluxo de caixa, Visão geral, Lançamentos e "
            "Contas bancárias.",
        ),
    ),
    "1.6.1": (
        Novidade(
            "", "Janelas inteiras em qualquer tela",
            "Em notebook e tela menor, os cadastros agora abrem do tamanho da tela, com "
            "Salvar e Cancelar sempre à vista. Quando tem muita coisa, é o meio da janela "
            "que rola.",
        ),
        Novidade(
            "", "Atualizar ficou mais seguro",
            "Ao atualizar, aparece uma janelinha mostrando o andamento, e o Hub abre "
            "sozinho quando termina. Não precisa clicar no ícone.",
        ),
    ),
    "1.6.0": (
        Novidade(
            "vendas", "Vendas recorrentes: mensalidade sem esquecer",
            "Na aba Recorrentes do Vendas, cadastre uma vez a venda que se repete "
            "(mensalidade, fornecimento do mês). Ela aparece sozinha como venda "
            "pendente e já entra no Financeiro como conta a receber.",
        ),
        Novidade(
            "ordens", "Serviço recorrente na Ordem de Serviço",
            "Manutenção preventiva, limpeza mensal: cadastre em OS > Recorrentes e a "
            "ordem abre sozinha no Quadro alguns dias antes, com a cobrança no Financeiro.",
        ),
        Novidade(
            "financeiro", "Financeiro mostra o que é recorrente",
            "Em Lançamentos, filtre por Receitas recorrentes. No Painel, o A receber "
            "mostra quanto vem de mensalidades e contratos.",
        ),
    ),
    "1.5.5": (
        Novidade(
            "vendas", "Lançar venda com os produtos do Estoque",
            "Em Vendas > Lançar venda, comece a digitar e escolha o produto do Estoque: "
            "o preço vem sozinho e o saldo baixa quando a venda está paga. E o cliente "
            "cadastrado agora aparece na hora no campo Cliente do Balcão.",
        ),
    ),
    "1.5.4": (
        Novidade(
            "vendas", "Toda venda cai no Financeiro",
            "Venda paga na hora (dinheiro, Pix ou cartão) já entra no Financeiro como "
            "recebida. Venda a prazo continua virando conta a receber e fecha sozinha "
            "quando o cliente paga.",
        ),
    ),
    "1.5.1": (
        Novidade(
            "", "Melhorias pequenas agora chegam sozinhas",
            "Quando sair um ajuste pequeno, o Hub baixa sozinho e instala quando você "
            "fechar o programa. Na próxima vez que abrir, já está atualizado, sem clicar "
            "em nada. E tela nova aparece com a etiqueta Novo até você abrir.",
        ),
    ),
    "1.5.0": (
        Novidade(
            "agenda", "Agenda: seus clientes marcam sozinhos",
            "Na aba Online da Agenda, crie o seu link de agendamento e mande no WhatsApp "
            "ou ponha na bio do Instagram. O cliente escolhe o serviço, o dia e um horário "
            "livre, e o compromisso aparece aqui na hora, com o WhatsApp dele. Ele também "
            "pode cancelar pelo próprio link, dentro do prazo que você escolher.",
        ),
    ),
    "1.4.5": (
        Novidade(
            "estoque", "Estoque: etiquetas com código de barras",
            "Produto sem código? Clique em Gerar no cadastro e ele ganha um código "
            "que o leitor lê. Em Produtos > Etiquetas, imprima em folha A4 adesiva "
            "(Pimaco) ou na impressora de etiqueta, com nome e preço - ou salve em "
            "PDF. Depois de lançar uma nota em Entradas, o botão \"Etiquetas desta "
            "nota\" já traz a quantidade que chegou.",
        ),
    ),
    "1.4.4": (
        Novidade(
            "", "Início: o que pede atenção agora salta aos olhos",
            "O quadro \"Atenção\" ganhou cor: vermelho quando algo venceu, âmbar "
            "quando está chegando. E todos os textos do sistema agora têm acento.",
        ),
        Novidade(
            "financeiro", "Financeiro: despesa fixa e nomes mais claros",
            "No lançamento, marque se a despesa é fixa (aluguel, internet) ou "
            "variável - o Painel mostra quanto foi para cada uma. \"Repetição\" virou "
            "Recorrência, e o Fluxo mostra Saldo atual, Entradas e Saídas previstas "
            "e Saldo futuro, com o valor do dia numa coluna só.",
        ),
        Novidade(
            "estoque", "Estoque: ache o produto pelo nome",
            "Em Entradas e em Movimentações, digite parte do nome e escolha na lista. "
            "No cadastro, os campos agora se chamam Estoque mínimo e Estoque máximo.",
        ),
        Novidade(
            "ordens", "Ordens de Serviço agora se chamam OS",
            "O módulo aparece como OS, e a lista como Ordens de Serviço.",
        ),
    ),
    "1.4.3": (
        Novidade(
            "", "Celular: o resumo da empresa ficou completo",
            "Vendas de hoje comparadas com a semana passada na mesma hora, graficos "
            "de 7 e 30 dias, saldo previsto do mes e a lista do que precisa de voce "
            "hoje. Para conectar: menu da empresa > Ver no celular.",
        ),
    ),
    "1.4.2": (
        Novidade(
            "vendas", "Balcao: o Adicionar libera na hora",
            "Digitou o produto e o valor, o botao Adicionar ja acende. "
            "Nao precisa mais trocar de aba para ele funcionar.",
        ),
        Novidade(
            "agenda", "Agenda: o nome da cliente no horario",
            "Cada compromisso mostra, pequeno embaixo do titulo, para quem e. "
            "Bateu o olho, ja sabe quem vem.",
        ),
        Novidade(
            "estoque", "Estoque: foto do produto",
            "Coloque uma foto no cadastro do produto. Ela aparece na lista, "
            "na busca e no Balcao, na hora de vender.",
        ),
    ),
}


def pendentes(
    settings,
    instalada: str,
    modulos: Iterable[str],
    versoes: dict[str, tuple[Novidade, ...]] | None = None,
) -> list[Novidade]:
    """O que esta pessoa ainda nao viu e que diz respeito a ela.

    Do mais novo para o mais antigo. Sem marca guardada (primeira abertura com
    este recurso), conta so a versao instalada - e nao o historico inteiro.
    """
    versoes = VERSOES if versoes is None else versoes
    vista = str(settings.get(SECAO, "vista", "") or "")
    tem = {str(m).lower() for m in modulos}
    achadas: list[Novidade] = []
    for versao in sorted(versoes, key=numeros, reverse=True):
        if mais_nova(versao, instalada):
            continue  # texto de uma versao que ainda nao chegou aqui
        if vista:
            if not mais_nova(versao, vista):
                continue  # ja contada
        elif numeros(versao) != numeros(instalada):
            continue
        achadas.extend(n for n in versoes[versao] if not n.app_id or n.app_id in tem)
    return achadas


def marcar_vista(settings, instalada: str) -> None:
    """Tudo ate a versao instalada ja foi contado. So anda para a frente."""
    vista = str(settings.get(SECAO, "vista", "") or "")
    if vista and not mais_nova(instalada, vista):
        return
    settings.set(SECAO, "vista", str(instalada))
    settings.save()


# ---------------------------------------------------------------- telas novas --
#: "app_id/Titulo da aba" que mostram "Novo" ate a primeira visita.
#: Tire daqui quando a tela deixar de ser novidade.
TELAS_NOVAS: frozenset[str] = frozenset({
    "agenda/Online", "agenda/Serviços", "clientes/Parceiros",
    "vendas/Resultado", "financeiro/Resultado", "estoque/Compras", "estoque/Fornecedores",
})

#: nas preferencias de cada aplicativo: as telas novas que ja foram abertas
TELAS_VISTAS = "telas_vistas"


def _vistas(prefs) -> list[str]:
    vistas = prefs.get(TELAS_VISTAS) or []
    return list(vistas) if isinstance(vistas, list) else []


def tela_nova(prefs, app_id: str, titulo: str) -> bool:
    """A aba desta tela ainda mostra a etiqueta "Novo"?"""
    chave = f"{app_id}/{titulo}"
    return chave in TELAS_NOVAS and chave not in _vistas(prefs)


def marcar_tela_vista(prefs, app_id: str, titulo: str) -> None:
    """A pessoa abriu a tela: a etiqueta some e nao volta."""
    vistas = _vistas(prefs)
    chave = f"{app_id}/{titulo}"
    if chave not in vistas:
        prefs.set(TELAS_VISTAS, [*vistas, chave])

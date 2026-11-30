// O e-mail "chegou um agendamento": validacao e montagem (sem Deno, sem rede).
// Testado em supabase/functions/tests/avisar-reserva.test.mjs.

import { montarCarta } from "../_compartilhado/carta.ts";

export type AvisoDeReserva = {
  email?: string;
  empresa?: string;
  servico?: string;
  /** Hora da loja: AAAA-MM-DDTHH:MM */
  inicio?: string;
  nome?: string;
  telefone?: string;
};

export function uuidValido(texto: unknown): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(texto ?? ""));
}

/** 2026-11-05T14:30 -> 05/11 às 14:30 */
export function quando(inicio: string): string {
  const achado = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(inicio ?? "");
  return achado ? `${achado[3]}/${achado[2]} às ${achado[4]}` : String(inicio ?? "");
}

function telefoneDeLer(numero: string): string {
  const digitos = String(numero ?? "").replace(/\D/g, "");
  const achado = /^(\d{2})(\d{4,5})(\d{4})$/.exec(digitos);
  return achado ? `(${achado[1]}) ${achado[2]}-${achado[3]}` : digitos;
}

/** O aviso ao dono da agenda, no molde da DumTech. Tudo que veio do formulario entra escapado no HTML. */
export function montarAviso(dados: AvisoDeReserva): { assunto: string; texto: string; html: string } {
  const data = quando(String(dados.inicio ?? ""));
  const nome = String(dados.nome ?? "").trim();
  const servico = String(dados.servico ?? "").trim();
  const telefone = telefoneDeLer(String(dados.telefone ?? ""));
  const resumo: [string, string][] = [["Cliente", nome], ["Serviço", servico], ["Quando", data]];
  if (telefone) resumo.push(["WhatsApp", telefone]);
  return montarCarta({
    assunto: `Novo agendamento: ${servico} em ${data}`,
    etiqueta: "Agenda",
    titulo: "Chegou um agendamento",
    saudacao: false,
    previa: `${nome} marcou ${servico} para ${data}.`,
    blocos: [
      { p: `${nome} marcou ${servico} para ${data}, pelo seu link de agendamento.` },
      { resumo },
      { p: "Quando você abrir o DumTech Hub, este horário entra sozinho na Agenda. Não precisa anotar nada." },
    ],
  });
}

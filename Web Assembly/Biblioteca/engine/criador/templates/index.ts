import type { ArquivoGerado, ContextoTemplate, TipoDeProjeto } from '../tipos';
import { templateApiTs, templateCliTs, templateLibTs } from './backend';
import { templateElectronTs, templatePython } from './python-electron';
import { templateJogoWeb, templateWebTs, templateWebVanilla } from './web';

export type GeradorDeTemplate = (ctx: ContextoTemplate) => ArquivoGerado[];

/** Registro tipo → template completo e autônomo. */
export const TEMPLATES_POR_TIPO: Record<TipoDeProjeto, GeradorDeTemplate> = {
  'web-vanilla': templateWebVanilla,
  'web-ts': templateWebTs,
  'jogo-web': templateJogoWeb,
  'api-ts': templateApiTs,
  'cli-ts': templateCliTs,
  'lib-ts': templateLibTs,
  python: templatePython,
  'electron-ts': templateElectronTs,
};

export function listarTiposDeProjeto(): TipoDeProjeto[] {
  return Object.keys(TEMPLATES_POR_TIPO) as TipoDeProjeto[];
}

export function ehTipoDeProjeto(valor: string): valor is TipoDeProjeto {
  return Object.prototype.hasOwnProperty.call(TEMPLATES_POR_TIPO, valor);
}

export function gerarComTemplate(tipo: TipoDeProjeto, ctx: ContextoTemplate): ArquivoGerado[] {
  const gerador = TEMPLATES_POR_TIPO[tipo];
  if (!gerador) throw new Error('Tipo de projeto desconhecido: ' + tipo);
  return gerador(ctx);
}

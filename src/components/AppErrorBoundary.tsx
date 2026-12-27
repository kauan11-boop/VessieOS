import { Component, type ReactNode } from 'react';

interface Props {
  /** Nome do app (exibido no fallback). */
  name?: string;
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Error Boundary por janela: um throw dentro de um app mostra fallback
 * local com retry em vez de derrubar o desktop inteiro (tela branca).
 * Pré-requisito de resiliência para os chunks lazy por app.
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error): void {
    // Log de diagnóstico; sem telemetria (nada sai do navegador).
    console.error(`[VessieOS] erro no app ${this.props.name ?? ''}:`, error);
  }

  private retry = () => this.setState({ error: null });

  private reloadForChunk = () => {
    window.location.reload();
  };

  render(): ReactNode {
    if (this.state.error) {
      const message = this.state.error.message || 'Erro inesperado.';
      // Vite/Rollup e navegadores variam a mensagem quando um chunk JS/CSS
      // antigo, ausente ou bloqueado falha. React.lazy mantém a Promise rejeitada
      // em cache; apenas limpar o ErrorBoundary não refaz o import. Nesses casos,
      // recarregar a página é o retry correto para buscar o manifesto/asset atual.
      const staleChunk = /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|failed to load module script|chunkloaderror|loading (?:css )?chunk .* failed|unable to preload css|error loading css chunk|dynamically imported module/i.test(message);
      return (
        <div className="app-error" role="alert" style={{ padding: 20, display: 'grid', gap: 10, justifyItems: 'start' }}>
          <strong>O app {this.props.name ?? ''} encontrou um erro.</strong>
          <span style={{ opacity: 0.75, fontSize: 13 }}>{message}</span>
          {staleChunk ? (
            <>
              <span style={{ opacity: 0.75, fontSize: 13 }}>A versão desta aba pode estar desatualizada. Recarregue o site para buscar os arquivos atuais.</span>
              <button className="mini-btn" onClick={this.reloadForChunk}>Recarregar site</button>
            </>
          ) : (
            <button className="mini-btn" onClick={this.retry}>Tentar novamente</button>
          )}
        </div>
      );
    }
    return this.props.children;
  }
}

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

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="app-error" role="alert" style={{ padding: 20, display: 'grid', gap: 10, justifyItems: 'start' }}>
          <strong>O app {this.props.name ?? ''} encontrou um erro.</strong>
          <span style={{ opacity: 0.75, fontSize: 13 }}>{this.state.error.message || 'Erro inesperado.'}</span>
          <button className="mini-btn" onClick={this.retry}>Tentar novamente</button>
        </div>
      );
    }
    return this.props.children;
  }
}

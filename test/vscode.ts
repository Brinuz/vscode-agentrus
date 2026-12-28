/** The slice of the `vscode` module the tested code touches at runtime. */

const settings = new Map<string, unknown>();

export function setConfiguration(values: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(values)) {
    settings.set(key, value);
  }
}

export function resetConfiguration(): void {
  settings.clear();
}

export const workspace = {
  getConfiguration(section: string) {
    return {
      get<T>(key: string, fallback?: T): T | undefined {
        const full = `${section}.${key}`;
        return settings.has(full) ? (settings.get(full) as T) : fallback;
      },
    };
  },
};

export class Disposable {
  constructor(private readonly onDispose: () => void) {}

  dispose(): void {
    this.onDispose();
  }
}

export class EventEmitter<T> {
  private listeners: ((value: T) => void)[] = [];

  readonly event = (listener: (value: T) => void): Disposable => {
    this.listeners.push(listener);
    return new Disposable(() => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    });
  };

  fire(value: T): void {
    for (const listener of [...this.listeners]) {
      listener(value);
    }
  }

  dispose(): void {
    this.listeners = [];
  }
}

export const Uri = {
  file: (fsPath: string) => ({ fsPath, scheme: "file", path: fsPath }),
};

export const TerminalLocation = { Panel: 1, Editor: 2 };

export class ThemeIcon {
  constructor(readonly id: string) {}
}

export const window = {
  createTerminal: (options: object) => ({ ...options, sendText() {}, show() {}, dispose() {} }),
  onDidCloseTerminal: () => new Disposable(() => {}),
  showInformationMessage: async () => undefined,
  showWarningMessage: async () => undefined,
  showErrorMessage: async () => undefined,
};

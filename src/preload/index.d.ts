export type Api = Record<string, never>;

declare global {
  interface Window {
    api: Api;
  }
}

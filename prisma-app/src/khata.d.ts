// جڑ والے CommonJS سرور (../../server.js) کی ٹائپ تعریف۔
declare module '*server.js' {

  export interface KhataDb {
    usePg: boolean;
    init(): Promise<void>;
    [key: string]: unknown;
  }

  export interface KhataResponse {
    setHeader(name: string, value: string): void;
    send(body: string | Buffer): void;
  }

  export interface KhataApp {
    get(path: string, handler: (req: unknown, res: KhataResponse) => void): void;
    listen(port: number, host: string, callback?: () => void): unknown;
  }

  const pkg: {
    createApp(db: KhataDb): KhataApp;
    createDb(options?: { url?: string }): KhataDb;
  };

  export default pkg;

}

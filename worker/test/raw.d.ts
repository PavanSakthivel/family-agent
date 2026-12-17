// Lets tests import a file's text with Vite's `?raw` suffix.
declare module "*?raw" {
  const text: string;
  export default text;
}

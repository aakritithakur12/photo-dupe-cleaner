/** electron-vite: `import p from './file?modulePath'` builds the file separately and gives its path. */
declare module '*?modulePath' {
  const modulePath: string
  export default modulePath
}

declare module "pdfmake/build/pdfmake" {
  interface Stream {
    on(event:"data", callback:(bytes:Uint8Array)=>void):void;
    on(event:"error", callback:(error:Error)=>void):void;
    on(event:"end", callback:()=>void):void;
    end():void;
  }
  const pdfMake: {
    addVirtualFileSystem(fonts:Record<string,string>):void;
    createPdf(document:object):{getStream():Stream};
  };
  export default pdfMake;
}
declare module "pdfmake/build/vfs_fonts" {
  const fonts:Record<string,string>;
  export default fonts;
}

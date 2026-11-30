import pdfMake from "pdfmake/build/pdfmake";
import fonts from "pdfmake/build/vfs_fonts";

// Convert embedded SVG images into isolated vector viewports. Leaving them as
// image elements would send the artwork through PDFKit's bitmap decoder.
function expandImages(svg: Element, prefix = "asset", depth = 0) {
  for (const [i,image] of Array.from(svg.querySelectorAll("image")).entries()) {
    const src = image.getAttribute("href") ?? image.getAttribute("xlink:href") ?? "";
    if (!/^data:image\/svg\+xml[;,]/i.test(src)) continue;
    if (depth >= 12) throw Error("Слишком много вложенных SVG.");
    const comma = src.indexOf(",");
    const xml = /;base64/i.test(src.slice(0,comma))
      ? new TextDecoder().decode(Uint8Array.from(atob(src.slice(comma+1)),c=>c.charCodeAt(0)))
      : decodeURIComponent(src.slice(comma+1));
    const root = new DOMParser().parseFromString(xml,"image/svg+xml").documentElement;
    if (root.localName !== "svg") throw Error("Не удалось прочитать вложенный SVG.");
    const namespace = prefix+i+"-";
    const ids = new Map<string,string>();
    for (const el of [root,...root.querySelectorAll("[id]")]) {
      if (el.id) { ids.set(el.id,namespace+el.id); el.id=namespace+el.id; }
    }
    for (const el of [root,...root.querySelectorAll("*")]) {
      for (const attr of Array.from(el.attributes)) {
        if (attr.localName==="href" && attr.value.startsWith("#") && ids.has(attr.value.slice(1)))
          attr.value="#"+ids.get(attr.value.slice(1));
        else if (attr.value.includes("url("))
          attr.value=attr.value.replace(/url\(\s*['"]?#([^)'"]+)['"]?\s*\)/g,(original,id)=>
            ids.has(id) ? "url(#"+ids.get(id)+")" : original);
      }
      if (el.localName==="style") el.textContent=(el.textContent??"").replace(/#([\w-]+)/g,(token,id)=>ids.has(id)?"#"+ids.get(id):token);
    }
    if (!root.hasAttribute("viewBox")) {
      const w=parseFloat(root.getAttribute("width")??"300"), h=parseFloat(root.getAttribute("height")??"150");
      root.setAttribute("viewBox",`0 0 ${w} ${h}`);
    }
    for (const key of ["x","y","width","height","preserveAspectRatio"]) {
      if (image.hasAttribute(key)) root.setAttribute(key,image.getAttribute(key)!);
    }
    if (!root.hasAttribute("fill")) root.setAttribute("fill","black");
    if (!root.hasAttribute("stroke")) root.setAttribute("stroke","none");
    const group = svg.ownerDocument!.createElementNS(svg.namespaceURI,"g");
    for (const key of ["id","transform","clip-path","mask","opacity"])
      if (image.hasAttribute(key)) group.setAttribute(key,image.getAttribute(key)!);
    expandImages(root,namespace,depth+1);
    group.append(root); image.replaceWith(group);
  }
}

export async function vectorPdf(svg: SVGSVGElement, width: number, height: number) {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  // PDF viewers antialias each painted face independently. The vector base
  // closes hairline seams at shared edges and leaves every face editable.
  for (const house of copy.querySelectorAll("[data-house]")) {
    const outline=house.querySelector('[data-part="outline"]');
    if (!outline) continue;
    const base=copy.ownerDocument.createElementNS(copy.namespaceURI,"path");
    base.setAttribute("d",outline.getAttribute("d")!);
    base.setAttribute("fill",house.getAttribute("fill")!);
    house.prepend(base);
  }
  expandImages(copy);
  const w = width*72/96, h = height*72/96;
  pdfMake.addVirtualFileSystem(fonts);
  const stream = pdfMake.createPdf({pageSize:{width:w,height:h},pageMargins:0,
    content:[{svg:new XMLSerializer().serializeToString(copy),width:w,height:h,absolutePosition:{x:0,y:0}}]}).getStream();
  return new Promise<Blob>((resolve,reject)=>{
    const chunks: BlobPart[] = [];
    stream.on("data",data=>chunks.push(new Uint8Array(data).buffer));
    stream.on("error",reject);
    stream.on("end",()=>resolve(new Blob(chunks,{type:"application/pdf"})));
    stream.end();
  });
}

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { unzipSync } from "fflate";
import BatchExport from "../src/components/library/BatchExport";
import { webpRecipe } from "../src/lib/webpRecipe";
import { exportUrl } from "../src/lib/workExport";

vi.mock("react-i18next",()=>({useTranslation:()=>({t:(key:string)=>key})}));
vi.mock("../src/lib/api",()=>({BASE:"",WINDOW_ID:"test"}));

afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();localStorage.removeItem("art.export.format");});

it("routes originals, privacy and JPEG quality independently from display",()=>{
  expect(exportUrl("/works/a/display","original")).toBe("/works/a/file?original=true");
  expect(exportUrl("/works/a/display","jpg",true,82)).toBe("/works/a/file?format=jpg&quality=82&with_params=false");
  expect(exportUrl("/works/a/display","jxl",false)).toBe("/works/a/file?format=jxl&with_params=false");
});
it.each(["jP  ","JXL "])("reads a %s recipe without decoding pixels",async tag=>{
  const box=(type:string,data:string)=>{
    const text=new TextEncoder().encode(type+data);
    const bytes=new Uint8Array(4+text.length);
    new DataView(bytes.buffer).setUint32(0,bytes.length);
    bytes.set(text,4);return bytes;
  };
  const recipe=btoa(JSON.stringify([3,"seed:42",{id:"a"}]));
  const blob = new Blob([box(tag,"abcd"),box("jp2c","xyz"),box("xml ","<art:recipe>"+recipe+"</art:recipe>")]);
  expect(await webpRecipe(blob)).toEqual({parameters:"seed:42","art-studio":'{"id":"a"}'});
});
it.each([false,true])("writes only complete ZIPs, write failure=%s",async fail=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const parts:Uint8Array[]=[];
  const stream={close:vi.fn(),abort:vi.fn(async()=>{}),write:vi.fn(async(b:Uint8Array)=>{
    if(fail)throw new Error("disk full");
    parts.push(b);
  })};
  Object.defineProperty(window,"showSaveFilePicker",{configurable:true,value:async()=>({createWritable:async()=>stream})});
  vi.stubGlobal("fetch",vi.fn(async()=>new Response(Uint8Array.of(1,2,3),{headers:{"content-type":"image/webp"}})));
  const host=document.body.appendChild(document.createElement("div"));
  const root=createRoot(host);
  try{
    await act(async()=>root.render(<BatchExport ids={["one","two"]} disabled={false}/>));
    await act(async()=>host.querySelector("button")!.click());
    const zip=Array.from(host.querySelectorAll("button")).find(b=>b.textContent==="media.zip")!;
    await act(async()=>{zip.click();await vi.waitFor(()=>expect(fail?stream.abort:stream.close).toHaveBeenCalledOnce());});
    if(fail){expect(stream.close).not.toHaveBeenCalled();expect(host.textContent).toContain("media.error");}
    else{
      const files=unzipSync(new Uint8Array(await new Blob(parts.map(part=>part.slice())).arrayBuffer()));
      expect(Object.keys(files)).toEqual(["one.webp","two.webp"]);
      expect([...files["one.webp"]]).toEqual([1,2,3]);
    }
  }finally{
    Reflect.deleteProperty(window,"showSaveFilePicker");act(()=>root.unmount());host.remove();
  }
});
it.each(["duplicate", "wrong-format", "cancel"] as const)("does not publish an incomplete ZIP: %s", async reason => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const stream = { close: vi.fn(), abort: vi.fn(async () => {}), write: vi.fn() };
  const picker = vi.fn(async () => {
    if (reason === "cancel") throw new DOMException("Cancelled", "AbortError");
    return { createWritable: async () => stream };
  });
  Object.defineProperty(window, "showSaveFilePicker", { configurable: true, value: picker });
  const request = vi.fn(async () => new Response(Uint8Array.of(1), { headers: { "content-type": "image/png" } }));
  vi.stubGlobal("fetch", request);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<BatchExport ids={reason === "duplicate" ? ["one","one"] : ["one"]} disabled={false} />));
    await act(async () => host.querySelector("button")!.click());
    const zip = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "media.zip")!;
    await act(async () => {
      zip.click();
      if (reason === "wrong-format") await vi.waitFor(() => expect(stream.abort).toHaveBeenCalledOnce());
    });
    expect(stream.close).not.toHaveBeenCalled();
    if (reason === "duplicate") expect(picker).not.toHaveBeenCalled();
    if (reason !== "wrong-format") expect(request).not.toHaveBeenCalled();
    if (reason === "cancel") expect(host.textContent).not.toContain("media.error");
    else expect(host.textContent).toContain("media.error");
  } finally {
    Reflect.deleteProperty(window,"showSaveFilePicker"); act(() => root.unmount()); host.remove();
  }
});

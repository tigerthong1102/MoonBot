import {expect,it} from "vitest";
import {readChatFiles, readMemoryText} from "./browser-chat-files";

it("keeps filenames, UTF-8 content and document order",async()=>{
  expect(await readChatFiles([new File(["Đơn hàng"],"A.txt"),new File(["1,2"],"B.csv")],0))
    .toEqual(["A.txt\nĐơn hàng","B.csv\n1,2"]);
});
it("rejects an unreadable or oversized batch without truncating it",async()=>{
  const text=new File(["Hello"],"sample.txt");
  await expect(readChatFiles([text],524287)).rejects.toThrow();
  for(const file of [new File(["a\0b"],"binary.txt"),new File(["  "],"blank.txt"),new File(["abc"],"a.exe")])
    await expect(readChatFiles([text,file],0)).rejects.toThrow();
});

it("decodes UTF-16 spreadsheet exports and preserves numeric strings",async()=>{
  const bytes=new Uint16Array([0xfeff,...Array.from("Mã\tTổng\r\n001\t700",c=>c.charCodeAt(0))]);
  const file=new File([bytes],"sales.tsv");
  expect(await readChatFiles([file],0)).toEqual(["sales.tsv\nMã\tTổng\r\n001\t700"]);
});

it("cancels before reading and counts UTF-8 bytes across the batch",async()=>{
  const file=new File(["đ"],"a.csv");
  const controller=new AbortController();
  controller.abort();
  await expect(readChatFiles([file],0,undefined,controller.signal)).rejects.toThrow();
  expect(await readChatFiles([file],524280)).toEqual(["a.csv\nđ"]);
  await expect(readChatFiles([file,file],524273)).rejects.toThrow("length");
});

it("counts only the extracted UTF-8 content for a memory source",async()=>{
  const text="đ".repeat(262144);
  await expect(readMemoryText(new File([text],"Hướng dẫn.txt"))).resolves.toEqual(text);
  await expect(readMemoryText(new File([text,"a"],"SKILL.md"))).rejects.toThrow("length");
});

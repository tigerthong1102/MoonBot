import {expect,it} from "vitest";
import {readChatFiles} from "./browser-chat-files";

it("keeps filenames, UTF-8 content and document order",async()=>{
  expect(await readChatFiles([new File(["Đơn hàng"],"A.txt"),new File(["1,2"],"B.csv")],0))
    .toEqual(["A.txt\nĐơn hàng","B.csv\n1,2"]);
});
it("rejects an unreadable or oversized batch without truncating it",async()=>{
  const text=new File(["Hello"],"sample.txt");
  await expect(readChatFiles([text],47999)).rejects.toThrow();
  for(const file of [new File(["a\0b"],"binary.txt"),new File(["  "],"blank.txt"),new File(["abc"],"a.exe")])
    await expect(readChatFiles([text,file],0)).rejects.toThrow();
});

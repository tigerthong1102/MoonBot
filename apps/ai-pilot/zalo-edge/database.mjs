export function database(sql){
  const query=(text,values)=>sql.exec(text,...values.map(value=>
    ArrayBuffer.isView(value)?Uint8Array.from(value).buffer:value));
  return {
    exec:text=>sql.exec(text).toArray(),
    prepare:text=>({
      all:(...values)=>query(text,values).toArray(),
      iterate:(...values)=>query(text,values),
      get:(...values)=>query(text,values).toArray()[0],
      run:(...values)=>{
        query(text,values).toArray();
        const {changes,lastInsertRowid}=sql.exec("SELECT changes() AS changes,last_insert_rowid() AS lastInsertRowid").one();
        return {changes,lastInsertRowid};
      },
    }),
  };
}

const {Readable}=require('stream');
const sharp=require('sharp');
const {imageUpload}=require('../src/middleware/imageUpload');
function upload(parts) {
  const boundary='security-test-boundary';
  const rawBody=Buffer.concat([...parts.map(({name,body,mime})=>Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"${mime?'; filename="test.png"':''}\r\n${mime?`Content-Type: ${mime}\r\n`:''}\r\n`),
    Buffer.isBuffer(body)?body:Buffer.from(body),Buffer.from('\r\n')
  ])),Buffer.from(`--${boundary}--\r\n`)]);
  const req=Readable.from([]);Object.assign(req,{rawBody,headers:{'content-type':`multipart/form-data; boundary=${boundary}`},is:()=>true});
  return new Promise(resolve=>{
    const res={status(code){this.code=code;return this;},json(body){resolve({code:this.code,body});}};
    imageUpload({fieldName:'image',maxBytes:2097152,allowedMimeTypes:['image/png','image/jpeg','image/webp']})(req,res,()=>resolve({code:200,file:req.file}));
  });
}
test('multipart validates actual content before advancing the controller',async()=>{
  expect((await upload([{name:'image',mime:'image/png',body:'<script>bad</script>'}])).code).toBe(422);
  const buffer=await sharp({create:{width:2,height:2,channels:3,background:'blue'}}).png().toBuffer();
  expect((await upload([{name:'image',mime:'image/png',body:buffer}])).file.mime_type).toBe('image/png');
});
test('multipart rejects oversized fields, excess fields/files and total body size',async()=>{
  expect((await upload([{name:'title',body:'x'.repeat(8193)}])).code).toBe(413);
  expect((await upload(Array.from({length:21},(_,i)=>({name:`field${i}`,body:'x'})))).code).toBe(413);
  expect((await upload(Array.from({length:2},()=>({name:'image',mime:'image/png',body:'x'})))).code).toBe(413);
  expect((await upload([{name:'image',mime:'image/png',body:Buffer.alloc(2400000)}])).code).toBe(413);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {purchaseAttachments,purchaseFileError,PURCHASE_ATTACHMENT_MAX_BYTES} from './purchase-attachments.ts';

test('existing purchase attachments remain available without duplicating the compatible first file',()=>{
 const legacy={receipt_url:'https://example.com/old.jpg',receipt_path:'1/old.jpg'};
 assert.equal(purchaseAttachments(legacy)[0].path,'1/old.jpg');
 assert.equal(purchaseAttachments({...legacy,attachments:[]})[0].url,legacy.receipt_url);
 const files=[{url:'https://example.com/a.pdf',path:'1/a.pdf',name:'A.pdf',type:'application/pdf',size:3},{url:'https://example.com/b.jpg',path:'1/b.jpg',name:'B.jpg',type:'image/jpeg',size:4}];
 assert.deepEqual(purchaseAttachments({...legacy,attachments:files}),files);
 assert.deepEqual(purchaseAttachments({}),[]);
});

test('upload limits match purchase bucket types and reject oversized or excessive files',()=>{
 assert.equal(purchaseFileError([{type:'application/pdf',size:1},{type:'image/jpeg',size:10}]),null);
 assert.match(purchaseFileError([{type:'text/html',size:10}]),/JPG/);
 assert.match(purchaseFileError([{type:'image/png',size:PURCHASE_ATTACHMENT_MAX_BYTES+1}]),/10 MB/);
 assert.match(purchaseFileError(Array.from({length:11},()=>({type:'image/png',size:1}))),/10 files/);
});

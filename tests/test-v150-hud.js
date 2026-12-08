'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const adapter=fs.readFileSync(path.join(__dirname,'../khx-adapter.js'),'utf8');
const css=fs.readFileSync(path.join(__dirname,'../khx/src/khx.css'),'utf8');
assert.doesNotMatch(adapter,/mountQuickFx|khFxQuick|khQuickFx/);
assert.doesNotMatch(css,/#khFxQuick|#khQuickFx/);
assert.match(adapter,/window\.plOpen=function\(\)/);
assert.match(adapter,/window\.fxSend=function\(id\)\{sendPaidFx\(id,window\.plTarget\);\};/);
console.log('PASS v151 removes the table shortcut entirely and retains native target profile selection.');

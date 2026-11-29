const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {readFile,writeFile,mkdir}=require('node:fs/promises');
const {resolve,join,extname,sep}=require('node:path');
const http=require('node:http');
const root=resolve(process.argv[2]||'Charts'),artifacts=resolve('outputs/browser-checks');
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.woff2':'font/woff2','.ico':'image/x-icon'};
(async()=>{
 await mkdir(artifacts,{recursive:true});
 const server=http.createServer(async(req,res)=>{try{const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);const path=resolve(root,'.'+pathname+(pathname.endsWith('/')?'index.html':''));if(!path.startsWith(root+sep))throw Error('outside root');res.setHeader('Content-Type',MIME[extname(path)]||'application/octet-stream');res.end(await readFile(path));}catch{res.statusCode=404;res.end('missing');}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}/`;
 const browser=await chromium.launch({headless:true});const errors=[],external=[],timings=[];
 try{
 const context=await browser.newContext({viewport:{width:1440,height:1100},deviceScaleFactor:1});
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(r.url().startsWith('http')&&!r.url().startsWith(base))external.push(r.url());});
 const catalog=JSON.parse(await readFile(join(root,'catalog.json'),'utf8'));
 const examples=new Set(['Bitcoin_Realized_Price','Bitcoin_Hashrate_Price','Bitcoin_YTD_Return_Comparison_full','Bitcoin_Address_Balance','Bitcoin_Cycle_Low','MTD_Return_By_Year_Percentage','Bitcoin_YTD_Return_By_Year_Indexed']);
 if(!process.env.CHART_TEST_FOCUSED){
  for(const entry of catalog.charts){
   console.log(`http: ${entry.filename}`);
   const start=performance.now();await page.goto(base+entry.url);
   await page.evaluate(()=>SecretSatoshisChart.ready);
   timings.push({chart:entry.filename,protocol:'http',milliseconds:Math.round(performance.now()-start)});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),1440,entry.filename+' overflow');
   assert.equal(await page.evaluate(()=>{const a=SecretSatoshisChart;return a.view.entries.every(e=>{
    const s=e.definition,expected=s.values.flatMap((value,i)=>Number.isFinite(value)&&(a.state.modes[s.axis]!=='log'||value>0)?[{time:a.payload.x[s.start+i],value}]:[]);
    const actual=e.parts.flatMap(p=>p.api.data());return JSON.stringify(actual.map(p=>({time:p.time,value:p.value??p.close})))===JSON.stringify(expected);
   });}),true,entry.filename+' plotted parity');
   assert.equal(await page.evaluate(()=>document.fonts.check('700 32px Syne')),true);
   if(examples.has(entry.filename)){
    await page.screenshot({path:join(artifacts,entry.filename+'.png'),fullPage:true});
    // The shared export is exercised for each family and the maximum series count.
    const png=await page.evaluate(()=>SecretSatoshisChart.exportImage(false));
    const data=Buffer.from(png.split(',')[1],'base64');assert.equal(data.readUInt32BE(16),2400);assert.equal(data.readUInt32BE(20),1350);
    await writeFile(join(artifacts,entry.filename+'-export.png'),data);
   }
  }
  console.log(`PASS all ${catalog.charts.length} charts via http: exact plotted data, fonts, no overflow`);
 }
 // Responsive layouts, independent axes, range preservation and controls.
 for(const entry of catalog.charts.filter(e=>examples.has(e.filename))){
  await page.goto(base+entry.url);await page.evaluate(()=>SecretSatoshisChart.ready);
  const before=await page.evaluate(()=>SecretSatoshisChart.view.range());
  await page.locator('.solo').first().click();assert.equal(await page.evaluate(()=>SecretSatoshisChart.state.visible.size),1);
  await page.setViewportSize({width:390,height:844});await page.waitForTimeout(200);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  assert.equal(await page.evaluate(()=>SecretSatoshisChart.state.visible.size),1);
  assert.deepEqual(await page.evaluate(()=>SecretSatoshisChart.view.range()),before);
  assert.equal(await page.evaluate(()=>SecretSatoshisChart.view.charts.length),await page.evaluate(()=>Object.keys(SecretSatoshisChart.payload.axes).length));
  await page.locator('#reset').click();await page.waitForTimeout(100);
  if(await page.locator('#scale-left option[value="log"]').count()){
   await page.locator('#scale-left').selectOption('log');assert.equal(await page.evaluate(()=>SecretSatoshisChart.state.modes.left),'log');
   assert.equal(await page.evaluate(()=>SecretSatoshisChart.view.charts[1].priceScale('right').options().mode),1);
   await page.locator('#reset').click();
  }
  await page.screenshot({path:join(artifacts,entry.filename+'-mobile.png'),fullPage:true});
  await page.setViewportSize({width:1440,height:1100});await page.waitForTimeout(150);
 }
 // Embedded catalog preserves deep links, Featured shelf, clickable tags, and ?q= URL sync.
 await page.goto(base+'?chart=Bitcoin_Hashrate_Price');
 await page.waitForFunction(()=>document.querySelector('#chartFrame').src.includes('embed=1'));
 await page.waitForFunction(()=>document.querySelector('#chartFrame').contentWindow);
 await page.frameLocator('#chartFrame').locator('#chart-data').waitFor({state:'attached'});
 const frame=page.frames().find(f=>f.url().includes('Bitcoin_Hashrate_Price.html'));
 await frame.waitForFunction(()=>window.SecretSatoshisChart);await frame.evaluate(()=>SecretSatoshisChart.ready);
 assert.equal(await frame.locator('.site-nav').isVisible(),false);
 assert.ok(await page.locator('.featured-card').count()>0,'Featured shelf visible');
 await page.locator('#chartSearch').fill('on-chain');
 assert.ok(await page.locator('.chart-card').count()>0);
 assert.ok(page.url().includes('q=on-chain'),'Search syncs ?q= to URL');
 await page.locator('#closeViewer').click();assert.equal(await page.locator('#viewer').isVisible(),false);
 await page.locator('#chartSearch').fill('');assert.equal(await page.locator('.chart-card').count(),catalog.chart_count);
 // An unrelated window cannot resize the chart iframe.
 const height=await page.locator('#chartFrame').evaluate(e=>e.style.height);
 await page.evaluate(()=>window.postMessage({type:'ss-chart-size',id:'Bitcoin_Hashrate_Price',height:2999},'*'));
 assert.equal(await page.locator('#chartFrame').evaluate(e=>e.style.height),height);
 // Day zero is a real cycle reading, and controls use numeric ranges.
 await page.goto(base+'Bitcoin_Cycle_Low.html');await page.evaluate(()=>SecretSatoshisChart.ready);
 const maxDay=await page.evaluate(()=>SecretSatoshisChart.payload.x.at(-1));
 const expectedTo=Math.min(365,maxDay),probeDay=Math.min(100,Math.max(1,Math.floor(expectedTo/2)));
 await page.locator('[data-range="365D"]').click();
 await page.waitForFunction(to=>SecretSatoshisChart.view.range().to===to,expectedTo);
 assert.deepEqual(await page.evaluate(()=>SecretSatoshisChart.view.range()),{from:0,to:expectedTo});
 const point=await page.evaluate(day=>{const r=document.querySelector('.chart-pane').getBoundingClientRect();return {x:r.x+SecretSatoshisChart.view.charts[0].timeScale().timeToCoordinate(day),y:r.y+150};},probeDay);
 await page.mouse.move(point.x,point.y);await page.waitForTimeout(100);assert.equal(await page.locator('#reading-date').textContent(),`Day ${probeDay}`);
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 await writeFile(join(artifacts,'timings.json'),JSON.stringify(timings,null,2));
 console.log('PASS controls, mobile panels, catalog HTTP embeds, exports; no browser exceptions or remote requests');
 }finally{await browser.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});

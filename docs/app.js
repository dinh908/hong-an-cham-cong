'use strict';
const $=id=>document.getElementById(id);
const labels={IN:'Vào làm',OUT:'Ra ngoài',BACK:'Quay lại',END:'Ra về'};
const authKey='hong-an:oauth:'+location.pathname;
let token='',pin='',editId='',busy=false,pending=null;
const vnDate=new Intl.DateTimeFormat('vi-VN',{dateStyle:'full',timeZone:'Asia/Ho_Chi_Minh'});
$('today').textContent=vnDate.format(new Date());
function note(message) {
  $('notice').textContent=message;
  $('notice').hidden=!message;
}
async function api(op,data={}) {
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(window.ATTENDANCE_API)) throw Error('Website đang chờ kết nối bản triển khai Apps Script.');
  const response=await fetch(window.ATTENDANCE_API,{method:'POST',credentials:'omit',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({op,token,...data})});
  if (!response.ok) throw Error('Máy chủ chưa phản hồi. Vui lòng thử lại.');
  let result;
  try { result=await response.json(); } catch { throw Error('Kiểm tra URL /exec và quyền truy cập bản triển khai API.'); }
  if (!result.ok) throw Error(result.error||'Yêu cầu chưa hoàn tất.');
  return result.data;
}
async function run(fn) {
  if (busy) return;
  busy=true;note('');
  document.querySelectorAll('button').forEach(b=>b.disabled=true);
  try { await fn(); } catch(error) {
    if ($('editor').open) $('formError').textContent=error.message;
    else note(error.message);
  } finally { busy=false;document.querySelectorAll('button').forEach(b=>b.disabled=false); }
}
$('signin').onclick=()=>run(async()=>{
  const start=await api('login');
  if (new URL(start.url).origin!=='https://accounts.google.com') throw Error('Địa chỉ đăng nhập không hợp lệ.');
  sessionStorage.setItem(authKey,JSON.stringify({state:start.state,verifier:start.verifier}));
  location.assign(start.url);
});
async function init() {
  const query=new URLSearchParams(location.search);
  if (!query.has('code') && !query.has('error')) return;
  history.replaceState(null,'',location.pathname);
  const attempt=JSON.parse(sessionStorage.getItem(authKey)||'null');
  sessionStorage.removeItem(authKey);
  if (query.has('error')) throw Error('Đăng nhập Google đã bị hủy. Bạn có thể thử lại.');
  if (!attempt || attempt.state!==query.get('state')) throw Error('Phiên đã hết hạn. Bấm đăng nhập lại.');
  const account=await api('verify',{...attempt,code:query.get('code')});
  token=account.token;
  $('login').hidden=true;$('logout').hidden=false;
  if (account.role==='admin') {
    document.querySelector('main').classList.add('wide');
    $('title').textContent='Quản lý chấm công';$('intro').textContent=account.email;
    $('admin').hidden=false;await daily();
  } else {
    $('teacher').hidden=false;$('account').textContent=account.email;$('pin').focus();
  }
}
$('logout').onclick=()=>run(async()=>{try { await api('logout'); }finally{location.replace(location.pathname);} });
function button(text,click) {
  const b=document.createElement('button');b.type='button';b.textContent=text;b.onclick=()=>run(click);return b;
}
function upper(e){e.target.value=e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6);}
$('pin').oninput=$('newPin').oninput=upper;
$('pinForm').onsubmit=e=>{e.preventDefault();run(async()=>{
  const value=$('pin').value;const status=await api('status',{pin:value});pin=value;
  $('pin').value='';$('pinForm').hidden=true;$('shift').hidden=false;showShift(status);
});};
function showShift(s) {
  $('teacherName').textContent=s.name;
  $('intro').textContent='Điểm danh trong bán kính '+s.radius+' m.';
  $('actions').replaceChildren(...s.allowed.map(key=>button(labels[key],()=>record(key))));
  $('events').replaceChildren(...s.events.slice().reverse().map(([time,event])=>{
    const line=document.createElement('div');line.className='event';line.textContent=event;
    const t=document.createElement('time');t.textContent=time;line.append(t);return line;
  }));
  if (!s.events.length) $('events').textContent='Hôm nay chưa có lượt chấm công.';
}
async function record(event) {
  if (!navigator.geolocation) throw Error('Thiết bị chưa hỗ trợ định vị.');
  note('Đang lấy vị trí hiện tại…');
  let pos;
  try { pos=await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,reject,{enableHighAccuracy:true,timeout:20000,maximumAge:0})); }
  catch {throw Error('Hãy cho phép vị trí chính xác rồi thử lại.');}
  if (pending?.event!==event) pending={event,requestId:crypto.randomUUID()};
  const gps={lat:pos.coords.latitude,lon:pos.coords.longitude,time:pos.timestamp,accuracy:pos.coords.accuracy};
  const s=await api('record',{...pending,pin,gps});pending=null;showShift(s);note('Đã ghi nhận '+labels[event].toLowerCase()+'.');
}
function table(target,head,rows) {
  const t=document.createElement('table');
  const tr=t.createTHead().insertRow();
  head.forEach(s=>{const th=document.createElement('th');th.scope='col';th.textContent=s;tr.append(th);});
  const body=t.createTBody();
  rows.forEach(row=>{const r=body.insertRow();row.forEach(value=>{const td=r.insertCell();if(value instanceof Node)td.append(value);else td.textContent=value||'—';});});
  if(!rows.length){const td=body.insertRow().insertCell();td.colSpan=head.length;td.textContent='Chưa có dữ liệu.';}
  $(target).replaceChildren(t);
}
function filter(){return {day:$('day').value,ohio:$('site').value==='ohio'};}
function tab(staff){$('staff').hidden=!staff;$('daily').hidden=staff;$('goStaff').classList.toggle('secondary',!staff);$('goDay').classList.toggle('secondary',staff);}
async function daily(){
  const data=await api('dashboard',filter());$('day').value=data.day;tab(false);
  const rows=data.summary;
  $('stats').replaceChildren(...['Đang làm','Đang ra ngoài','Đã ra về'].map(status=>{
    const tag=document.createElement('span'),n=document.createElement('b');n.textContent=rows.filter(r=>r.status===status).length;tag.append(n,' '+status);return tag;
  }));
  table('report',['Giáo viên','Vào làm','Ra ngoài / quay lại','Ra về','Trạng thái'],rows.map(r=>[r.name,r.start,r.breaks.map(b=>b.out+' – '+(b.back||'…')).join(' · '),r.end,r.status]));
}
async function staff(){
  const rows=await api('list');tab(true);
  table('people',['Họ và tên','Gmail','Trạng thái','Thao tác'],rows.map(r=>{
    const controls=document.createElement('div');
    controls.append(button('Đổi mã',()=>edit(r)),button(r.active?'Ngừng truy cập':'Mở lại',async()=>{
      if (!confirm((r.active?'Ngừng quyền chấm công của ':'Mở lại quyền chấm công của ')+r.name+'?'))return;
      await api(r.active?'disable':'enable',{id:r.id});await staff();
    }));
    return [r.name,r.email,r.active?'Hoạt động':'Đã ngừng',controls];
  }));
}
function edit(r){
  editId=r?.id||'';$('editForm').reset();$('formError').textContent='';
  $('editTitle').textContent=r?'Đổi mã · '+r.name:'Thêm giáo viên';
  $('newFields').hidden=!!r;$('name').required=$('mail').required=!r;
  $('editor').showModal();
}
$('cancel').onclick=()=>$('editor').close();
$('editForm').onsubmit=e=>{e.preventDefault();run(async()=>{
  const b={pin:$('newPin').value};
  if(editId)await api('reset',{...b,id:editId});
  else await api('add',{...b,name:$('name').value,email:$('mail').value});
  $('editor').close();$('editForm').reset();await staff();note('Đã lưu thay đổi.');
});};
$('goDay').onclick=$('day').onchange=$('site').onchange=()=>run(daily);
$('goStaff').onclick=()=>run(staff);$('add').onclick=()=>edit();
function download(url,name){const a=document.createElement('a');a.href=url;a.download=name;a.click();}
$('export').onclick=()=>run(async()=>{
  const f=await api('export',filter());
  const url=URL.createObjectURL(new Blob([Uint8Array.from(atob(f.content),c=>c.charCodeAt(0))],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  download(url,f.name);setTimeout(()=>URL.revokeObjectURL(url),30000);
});
$('qr').onclick=()=>{
  const q=qrcode(0,'M');q.addData(new URL('./',location.href).href);q.make();
  download(q.createDataURL(8,32),'QR-Hong-An.gif');
};
run(init);

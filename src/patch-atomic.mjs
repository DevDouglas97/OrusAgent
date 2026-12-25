import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const fail = (message) => { throw new Error(message); };
const linuxOnly = () => { if (process.platform !== 'linux') fail('Atomic patch safety is supported only on Linux.'); };
function partsOf(relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || relative.includes('\\')) fail('Invalid relative path.');
  const parts = relative.split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) fail('Invalid relative path.');
  return parts;
}
function ident(s) { return { dev: Number(s.dev), ino: Number(s.ino), mode: Number(s.mode), nlink: Number(s.nlink), mtimeNs: s.mtimeNs?.toString(), ctimeNs: s.ctimeNs?.toString(), size: Number(s.size) }; }
function parentIdent(s) { return { dev: Number(s.dev), ino: Number(s.ino), mode: Number(s.mode) }; }
function same(a,b) { return !!a && !!b && a.dev===b.dev && a.ino===b.ino && a.mode===b.mode && a.nlink===b.nlink && a.size===b.size && String(a.mtimeNs)===String(b.mtimeNs) && String(a.ctimeNs)===String(b.ctimeNs); }
function validText(s) { return typeof s==='string' && !s.includes('\0') && Buffer.from(s,'utf8').toString('utf8')===s; }
async function checkedDirectory(p) { const s=await fs.lstat(p,{bigint:true}); if(s.isSymbolicLink()||!s.isDirectory()||s.nlink<1n) fail(`Unsafe directory: ${p}`); return s; }
async function chain(root, relative) {
  const absRoot=path.resolve(root); const chainPaths=[]; for(let p=absRoot;;p=path.dirname(p)){chainPaths.unshift(p); if(path.dirname(p)===p) break;}
  const dirs=[]; for(const p of chainPaths){ const st=await checkedDirectory(p); dirs.push({path:p,...parentIdent(st)}); } let cur=absRoot;
  const parts=partsOf(relative); for(const part of parts.slice(0,-1)){ cur=path.join(cur,part); const st=await checkedDirectory(cur); dirs.push({path:cur,...parentIdent(st)}); }
  return {absRoot,parts,dirs,parent:cur,name:parts.at(-1)};
}
async function resolveFile(resolveSafe, relative, expected) { const got=await resolveSafe(relative); if(typeof got!=='string'||path.resolve(got)!==expected) fail('resolveSafe returned an unexpected path.'); }
async function checkTarget(c, {read, expected, content}) {
  const file=path.join(c.parent,c.name); const st=await fs.lstat(file,{bigint:true}).catch(e=>e.code==='ENOENT'?null:Promise.reject(e));
  if(expected===null){ if(st) fail('Target appeared after snapshot (conflict).'); return null; }
  if(!st||st.isSymbolicLink()||!st.isFile()||st.nlink!==1n||!same(ident(st),expected)) fail('Target identity changed (conflict or unsafe file).');
  const actual=await read(file); if(typeof actual!=='string'||actual!==content) fail('Target content changed (conflict).');
  const after=await fs.lstat(file,{bigint:true}); if(!same(ident(after),expected)) fail('Target identity changed after read (conflict).');
  return after;
}
async function openParent(c) { return fs.open(c.parent, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW); }
async function recheckDirs(c, expected=c.dirs) { if(!Array.isArray(expected)||expected.length!==c.dirs.length) fail('Parent directory snapshot changed (conflict).'); for(let i=0;i<c.dirs.length;i++){ const d=c.dirs[i], e=expected[i]; if(d.path!==e.path||d.dev!==e.dev||d.ino!==e.ino||d.mode!==e.mode) fail('Parent directory snapshot changed (conflict).'); const p=parentIdent(await checkedDirectory(d.path)); if(p.dev!==d.dev||p.ino!==d.ino||p.mode!==d.mode) fail('Parent directory changed (conflict).'); } }
async function openBackupDir(c) {
  const anchoredRoot=await fs.open(c.absRoot,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
  try {
    const rootSt=await anchoredRoot.stat({bigint:true}); const recorded=c.dirs.find(d=>d.path===c.absRoot);
    if(!recorded||Number(rootSt.dev)!==recorded.dev||Number(rootSt.ino)!==recorded.ino||Number(rootSt.mode)!==recorded.mode) fail('Root directory changed (conflict).');
    const rootPath=`/proc/self/fd/${anchoredRoot.fd}`; await fs.mkdir(`${rootPath}/.orus`,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
    const orus=await fs.open(`${rootPath}/.orus`,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
    try { const os=await orus.stat({bigint:true}); if((Number(os.mode)&0o777)!==0o700) await orus.chmod(0o700); const op=`/proc/self/fd/${orus.fd}`;
      await fs.mkdir(`${op}/backups`,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
      const backup=await fs.open(`${op}/backups`,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW); const bs=await backup.stat({bigint:true}); if((Number(bs.mode)&0o777)!==0o700) await backup.chmod(0o700); await orus.close(); await anchoredRoot.close(); return backup;
    } catch(e){ await orus.close().catch(()=>{}); throw e; }
  } catch(e){ await anchoredRoot.close().catch(()=>{}); throw e; }
}

export async function snapshotPatchFile({root,relative,resolveSafe,read}) {
  linuxOnly(); if(typeof read!=='function'||typeof resolveSafe!=='function') fail('resolveSafe and read are required.');
  const c=await chain(root,relative); const file=path.join(c.parent,c.name); await resolveFile(resolveSafe,relative,file); const st=await fs.lstat(file,{bigint:true}).catch(e=>e.code==='ENOENT'?null:Promise.reject(e));
  if(st&&(st.isSymbolicLink()||!st.isFile()||st.nlink!==1n)) fail('Target must be a regular, non-linked file.');
  const content=st?await read(file):null; if(st&&typeof content!=='string') fail('read must return a string for an existing file.');
  if(st){ const now=await fs.lstat(file,{bigint:true}); if(!same(ident(st),ident(now))) fail('Target identity changed after read (conflict).'); }
  await recheckDirs(c); return {path:relative,file,content,identity:st?ident(st):null,parents:c.dirs};
}

export async function commitPatchFile({root,snapshot,after,resolveSafe,read,checkStop=async()=>{},failpoint=async()=>{}}) {
  linuxOnly(); if(!snapshot||typeof read!=='function'||typeof resolveSafe!=='function') fail('Invalid patch arguments.');
  if(after!==null&&!validText(after)) fail('after must be valid UTF-8 text without NUL.');
  if(after!==null&&Buffer.byteLength(after)>128*1024) fail('Output exceeds 128 KiB.');
  if(snapshot.content!==null&&!validText(snapshot.content)) fail('Snapshot content must be valid UTF-8 text without NUL.');
  const relative=snapshot.path,c=await chain(root,relative),file=path.join(c.parent,c.name); await resolveFile(resolveSafe,relative,file);
  const before=snapshot.content, expected=snapshot.identity; if((before===null)!==(expected===null)) fail('Invalid snapshot.');
  const validate=async()=>{ await recheckDirs(c,snapshot.parents); await resolveFile(resolveSafe,relative,file); await checkTarget(c,{read,expected,content:before}); };
  await validate(); let parentFd,backupFd,tmp,backupName=null,backupRel=null,committed=false;
  try {
    parentFd=await openParent(c); const ps=await parentFd.stat({bigint:true}), d=c.dirs.at(-1); if(Number(ps.dev)!==d.dev||Number(ps.ino)!==d.ino||Number(ps.mode)!==d.mode) fail('Parent fd identity changed (conflict).');
    const anchored=`/proc/self/fd/${parentFd.fd}`,target=`${anchored}/${c.name}`;
    if(after===null){ if(before===null) fail('Cannot undo removal of a nonexistent target.'); }
    else { tmp=`${anchored}/.orus-patch-${randomUUID()}`; const h=await fs.open(tmp,'wx',0o600); try { await h.writeFile(after,'utf8'); if(expected!==null) await h.chmod(expected.mode&0o777); await h.sync(); } finally { await h.close(); } }
    if(before!==null){ backupFd=await openBackupDir(c); backupName=`${Date.now()}-${randomUUID()}.bak`; backupRel=path.relative(c.absRoot,path.join(c.absRoot,'.orus','backups',backupName)).split(path.sep).join('/'); const bp=`/proc/self/fd/${backupFd.fd}/${backupName}`; const bh=await fs.open(bp,'wx',0o600); try { await bh.writeFile(before,'utf8'); await bh.sync(); } finally { await bh.close(); } }
    await failpoint('staged'); await checkStop(); await failpoint('beforeCommit');
    if (backupFd) {
      const meta = await checkedDirectory(path.join(c.absRoot, '.orus'));
      void meta;
      const backupPath = path.join(c.absRoot, '.orus', 'backups');
      const current = await checkedDirectory(backupPath), held = await backupFd.stat({ bigint: true });
      if (current.dev !== held.dev || current.ino !== held.ino) fail('Backup directory changed (conflict).');
    }
    await validate();
    if(after===null) await fs.unlink(target); else if(before===null) await fs.link(tmp,target); else await fs.rename(tmp,target);
    committed=true; const result={written:relative,backup:backupRel}; if(after===null) result.removed=relative;
    try { if(tmp) await fs.unlink(tmp); } catch(e) { if(e.code!=='ENOENT') result.cleanupWarning=`Temporary-file cleanup failed: ${e.message}`; }
    return result;
  } catch(e) { if(!committed){ if(tmp) await fs.unlink(tmp).catch(()=>{}); if(backupName&&backupFd) await fs.unlink(`/proc/self/fd/${backupFd.fd}/${backupName}`).catch(()=>{}); } throw e;
  } finally { await backupFd?.close().catch(()=>{}); await parentFd?.close().catch(()=>{}); }
}

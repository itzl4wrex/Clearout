'use strict';
// Reads what Windows knows (startup entries, services, tasks, shortcuts, settings keys) for the deep scan.
const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
const str = (v) => (v == null ? '' : String(v));

const FACTS_SCRIPT = String.raw`$ErrorActionPreference='SilentlyContinue'
function Short($n){ ($n -replace '^HKEY_LOCAL_MACHINE','HKLM') -replace '^HKEY_CURRENT_USER','HKCU' }
$sw=@(); foreach($root in 'HKCU:\Software','HKLM:\SOFTWARE','HKLM:\SOFTWARE\WOW6432Node'){ Get-ChildItem -LiteralPath $root | ForEach-Object { $subs=@(Get-ChildItem -LiteralPath $_.PSPath | ForEach-Object { $_.PSChildName }); $sw += [pscustomobject]@{ key=(Short $_.Name); subs=$subs } } }
$ap=@(); foreach($root in 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths'){ Get-ChildItem -LiteralPath $root | ForEach-Object { $ap += [pscustomobject]@{ key=(Short $_.Name); target=(Get-ItemProperty -LiteralPath $_.PSPath).'(default)' } } }
$run=@(); foreach($k in 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run','HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce','HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce'){ $p=Get-ItemProperty -LiteralPath $k; if($p){ foreach($n in $p.PSObject.Properties){ if($n.Name -notlike 'PS*'){ $run += [pscustomobject]@{ key=(Short ((Get-Item -LiteralPath $k).Name)); name=$n.Name; data=[string]$n.Value } } } } }
$svc=@(Get-CimInstance Win32_Service | ForEach-Object { [pscustomobject]@{ name=$_.Name; display=$_.DisplayName; path=$_.PathName } })
$tasks=@(Get-ScheduledTask | ForEach-Object { [pscustomobject]@{ name=$_.TaskName; path=$_.TaskPath; exec=[string](($_.Actions | Select-Object -First 1).Execute) } })
$ws=New-Object -ComObject WScript.Shell; $sc=@(); foreach($d in @([Environment]::GetFolderPath('Programs'),[Environment]::GetFolderPath('CommonPrograms'),[Environment]::GetFolderPath('Desktop'),[Environment]::GetFolderPath('CommonDesktopDirectory'))){ if($d){ Get-ChildItem -LiteralPath $d -Recurse -Filter *.lnk | ForEach-Object { $sc += [pscustomobject]@{ path=$_.FullName; target=$ws.CreateShortcut($_.FullName).TargetPath } } } }
ConvertTo-Json -InputObject ([pscustomobject]@{ software=$sw; appPaths=$ap; run=$run; services=$svc; tasks=$tasks; shortcuts=$sc }) -Compress -Depth 4`;

function parseFacts(text) {
  let o = {};
  try { o = JSON.parse(text || '{}') || {}; } catch { o = {}; }
  return {
    software: arr(o.software).map((x) => ({ key: str(x.key), subs: arr(x.subs).map(str) })).filter((x) => x.key),
    appPaths: arr(o.appPaths).map((x) => ({ key: str(x.key), target: str(x.target) })).filter((x) => x.key),
    run: arr(o.run).map((x) => ({ key: str(x.key), name: str(x.name), data: str(x.data) })).filter((x) => x.key && x.name),
    services: arr(o.services).map((x) => ({ name: str(x.name), display: str(x.display), path: str(x.path) })).filter((x) => x.name),
    tasks: arr(o.tasks).map((x) => ({ name: str(x.name), path: str(x.path), exec: str(x.exec) })).filter((x) => x.name),
    shortcuts: arr(o.shortcuts).map((x) => ({ path: str(x.path), target: str(x.target) })).filter((x) => x.path),
  };
}

function parseRegQuery(text) {
  const out = [];
  let key = null;
  for (const line of String(text).split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) { key = line.trim().replace(/^HKEY_LOCAL_MACHINE/i, 'HKLM').replace(/^HKEY_CURRENT_USER/i, 'HKCU'); continue; }
    const m = /^\s+(.+?)\s{4}(REG_[A-Z_]+)\s{4}(.*)$/.exec(line);
    if (m && key) out.push({ key, name: m[1], data: m[3] });
  }
  return out;
}

/** Registry values anywhere under Software whose data mentions one of the folders (advanced scan only). */
async function searchRefs(runExe, dirs, limit = 400) {
  const out = [];
  for (const d of dirs.slice(0, 3)) {
    for (const root of ['HKCU\\Software', 'HKLM\\SOFTWARE']) {
      const r = await runExe('reg.exe', ['query', root, '/s', '/f', d, '/d'], { timeout: 150000 });
      out.push(...parseRegQuery(r.stdout));
      if (out.length >= limit) return out.slice(0, limit);
    }
  }
  return out;
}

module.exports = { FACTS_SCRIPT, parseFacts, parseRegQuery, searchRefs };

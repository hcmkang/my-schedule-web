# 시험용 작은 서버. 이 컴퓨터에서만 열리며 public, server, test 폴더의 파일을 보여 준다
param([int]$포트 = 8190)
$뿌리 = Split-Path $PSScriptRoot
$문 = New-Object Net.HttpListener; $문.Prefixes.Add("http://localhost:$포트/"); $문.Start(); "켜짐 $포트"
$종류 = @{ '.html' = 'text/html'; '.js' = 'text/javascript'; '.css' = 'text/css' }
while ($true) {
    $c = $문.GetContext()
    try {
        $길 = $c.Request.Url.AbsolutePath; if ($길 -eq '/') { $길 = '/index.html' }
        if ($길 -notmatch '^/((server|test)/)?[A-Za-z0-9_]+\.(html|js|css)$') { $c.Response.StatusCode = 404; continue }
        $파일 = if ($Matches[1]) { Join-Path $뿌리 $길 } else { Join-Path $뿌리 "public$길" }
        if (-not (Test-Path -LiteralPath $파일)) { $c.Response.StatusCode = 404; continue }
        $b = [IO.File]::ReadAllBytes($파일)
        # 화면 시험: 서버 대신 바깥 창(ui.html)의 서버 코드로 요청을 보내게 한다
        if ($길 -match '^/(index|N07_admin)\.html$') { $b = [Text.Encoding]::UTF8.GetBytes([Text.Encoding]::UTF8.GetString($b).Replace('<script type="module"', '<script src="/test/bridge.js"></script><script type="module"')) }
        $c.Response.ContentType = $종류[[IO.Path]::GetExtension($파일)] + '; charset=utf-8'; $c.Response.Headers['Cache-Control'] = 'no-store'
        $c.Response.OutputStream.Write($b, 0, $b.Length)
    } catch { } finally { try { $c.Response.Close() } catch { } }
}

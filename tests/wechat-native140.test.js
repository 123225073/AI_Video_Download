import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

// A stale 1.3 helper still understands "profile", but misclassifies the new
// desktop entry points. Require the actual bundled helper to run the checks.
test('随包微信助手覆盖独立浏览窗口、预览与播放区分及作品标题换行，不访问桌面',
  {skip:process.platform!=='win32'},()=>{
    const helper=path.resolve('bin/collector/wechat-window-helper.exe');
    const raw=execFileSync(helper,['self-test'],{windowsHide:true,encoding:'utf8',timeout:8000});
    const report=JSON.parse(raw);
    assert.equal(report.status,'passed');
    assert.equal(report.uiAccessed,false);
    assert.ok(report.browserTitleChecks>=10,'请重新构建微信助手');
    assert.ok(report.cardLabelChecks>=5);
    assert.ok(report.previewChecks>=5);
    assert.doesNotMatch(raw,/https?:|@finder|NEVER_EXPORT|\\Users\\/i);
  });

test('微信复制链接等待新序列稳定，忽略清空、延迟、变更和无效地址，不接触系统剪贴板',
  {skip:process.platform!=='win32'},()=>{
    const command=`
      $ErrorActionPreference='Stop'
      $type=[Reflection.Assembly]::LoadFile((Resolve-Path 'bin/collector/wechat-window-helper.exe').Path).GetType('FengshaWeChatWindow')
      $poll=$type.GetMethod('PollLink',[Reflection.BindingFlags]'Static,NonPublic')
      $script:n=0
      $script:reads=0
      $sequence=[Func[uint32]]{[uint32]$script:n}
      $sample=[Func[string]]{
        $script:reads++
        switch ($script:n) {
          2 { return '' }
          3 { $script:n++;return 'https://weixin.qq.com/sph/transient' }
          5 { return 'http://weixin.qq.com/sph/example' }
          6 { return 'https://weixin.qq.com/sph/example?extra' }
          7 { return 'https://weixin.qq.com/sph/example_A-b' }
          default { return 'invalid' }
        }
      }
      $retry=[Func[bool]]{$script:n++;$script:n -lt 10}
      $result=$poll.Invoke($null,[object[]]@([uint32]1,$sequence,$sample,$retry))
      if ($result -ne 'https://weixin.qq.com/sph/example_A-b' -or $script:reads -ne 5){throw 'unstable sequence'}
      $result=$poll.Invoke($null,[object[]]@([uint32]7,$sequence,$sample,$retry))
      if ($result -or $script:reads -ne 7){throw 'stale value'}
      Write-Output 'passed'
    `;
    const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const output=execFileSync(shell,['-NoProfile','-NonInteractive','-Command',command],
      {windowsHide:true,encoding:'utf8',timeout:10000});
    assert.equal(output.trim(),'passed');
  });

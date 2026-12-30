# 墨家書櫃 MooFamily Bookshelf

[English](README.en.md)

讓讀墨家庭帳號成員，輕鬆瀏覽彼此選擇分享的書籍。

<img src="assets/brand/og-image.svg" alt="MooFamily Bookshelf - Share your bookshelf">

## 功能

- **家庭書櫃** — 一眼看到家人分享的藏書，不用借帳號、不用傳書名
- **互相借閱** — 申請家人開放的書，書主一鍵同意，自動完成讀墨借出流程
- **你決定要分享什麼** — 所有書籍預設不公開，由你逐本開放；也可以在設定打開「新書預設開放」，之後同步時個人書櫃裡還沒有的書（例如新買的書、從封存移回書櫃的書）會自動開放給家人
- **資料安全** — 所有資料透過 HTTPS 安全傳輸，以認證 Token 控管存取權限
- **跨家庭保留設定** — 離開或更換家庭，你的分享偏好不會消失
- **公開書櫃分享** — 把已開放的書做成書單，用連結分享給家庭以外的朋友；最多 5 份，每份可以放所有已開放的書，也可以自己挑，各自設有效期限、要不要密碼，也能隨時重設或關閉連結
- **登入驗證保護** — 可用 PIN 碼、圖形鎖或一次性驗證碼保護帳號，在新裝置加入或重新加入家庭時要先通過驗證
- **自架伺服器** — 可把資料放在自己的 Cloudflare 帳號；同步碼會帶上伺服器位址，家人加入時自動連到同一台
- **自己的檢視方式** — 在家庭書櫃把書標成最愛或隱藏，只影響自己的畫面，家人不會知道
- **手機也能看** — 透過手機版網頁瀏覽家庭書櫃，不限桌機

## 安裝

### Chrome Web Store（推薦）

適用瀏覽器：Chrome、Edge、Opera

[前往 Chrome 線上應用程式商店安裝](https://chromewebstore.google.com/detail/ogclfjfjdiminibemhbckobeapnohjnk?utm_source=github)

<details>

<summary>手動安裝（Chrome）</summary>

1. [下載最新版本](https://github.com/reginna-chao/moo-family-bookshelf/releases) (`moo-family-bookshelf-chrome-vX.X.X.zip`) 並解壓縮
2. 開啟 Chrome，在網址列輸入 `chrome://extensions/`
3. 打開右上角「開發人員模式」
4. 點擊「載入未封裝項目」，選取解壓縮的資料夾
5. 完成！前往讀墨網頁，你會看到「家庭書櫃」按鈕

</details>

### Firefox（桌面版 / Android™）

適用瀏覽器：Firefox

也支援 Firefox 桌面版與 Firefox for Android™（火狐手機版）。

[前往 Firefox 附加元件商店安裝](https://addons.mozilla.org/firefox/addon/moofamily-bookshelf/)

<details>

<summary>手動安裝（Firefox）</summary>

1. 從 [Releases](https://github.com/reginna-chao/moo-family-bookshelf/releases) 下載 `moo-family-bookshelf-firefox-vX.X.X-direct-install.xpi`
2. 開啟 Firefox，前往 `about:addons`
3. 點擊右上角齒輪圖示 →「從檔案安裝附加元件…」（Install Add-on From File）
4. 選取剛下載的 `.xpi` 並確認安裝
5. 完成！此為永久安裝（已簽署），會透過 `updates.json` 自動更新

</details>

## 使用方式

1. **建立家庭** — 在讀墨網頁點擊「家庭書櫃」，建立家庭後取得同步碼
2. **邀請家人** — 把同步碼傳給家人，對方輸入後就能加入
3. **選擇分享的書** — 在「個人書櫃管理」逐本切換開放/關閉，儲存後才同步；想讓個人書櫃裡還沒有的書（例如新買的書）在同步時自動開放，可以到設定打開「新書預設開放」
4. **瀏覽家庭書櫃** — 在「家庭書櫃」看到所有家人分享的書

手機使用者可以透過手機版網頁瀏覽家庭書櫃（建議先在電腦版完成一次同步）。

## 隱私

- 安全存取控制 — 所有資料透過 HTTPS 傳輸，以認證 Token 嚴格控管存取
- 只存必要的資料 — 不需要帳號、不記錄 Email、不追蹤使用者。伺服器會存你的顯示名稱、書單和設定
- 離開家庭即隔離 — 退出後，其他成員立刻無法看到你的書

完整隱私政策請參閱[隱私政策頁面](https://reginna-chao.github.io/moo-family-bookshelf/privacy-policy.html)。

## 常見問題

請參閱[常見問題頁面](https://reginna-chao.github.io/moo-family-bookshelf/#faq)。

---

## 開發者

想要貢獻或自建後端？請參閱 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 支持開發

如果這個專案對你有幫助，歡迎贊助！

<a href="https://ko-fi.com/rcwork" target="_blank"><img src="assets/kofi-button.webp" alt="Buy me a coffee on Ko-fi" height="40"></a>
<a href="https://rcwork.bobaboba.me/" target="_blank"><img src="assets/boba-button.svg" alt="Give me a Boba!" height="40"></a>

## 授權

[MIT License](LICENSE)

本專案與 Readmoo 讀墨無官方關聯。

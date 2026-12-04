import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ThemeProvider } from "./theme/ThemeProvider";
import "./index.css";

// 屏蔽 WebView 的默认右键菜单：桌面壳已关闭 WebView2 原生菜单，
// 这里再拦住浏览器默认行为，避免输入框等区域出现「复制/检查」等无关项。
// 业务右键菜单在组件内自行 preventDefault 后渲染。
document.addEventListener("contextmenu", (event) => {
  event.preventDefault();
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </React.StrictMode>,
);

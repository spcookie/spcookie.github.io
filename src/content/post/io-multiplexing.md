---
title: "IO多路复用-select、poll、epoll机制与区别"
publishDate: "2023-09-15T13:15:00Z"
updatedDate: "2023-09-15T13:15:00Z"
description: "整理几篇介绍 Linux I/O 多路复用的文章，便于对照 select、poll 和 epoll 的工作机制与差异。"
tags: ["kernel"]
---

select、poll 以及 epoll 是 Linux 系统的三个系统调用，也是 IO 多路复用模型的具体实现。

## 整理几篇文章

* [https://blog.csdn.net/adminpd/article/details/124553590](https://blog.csdn.net/adminpd/article/details/124553590)
* [https://blog.csdn.net/wteruiycbqqvwt/article/details/90299610](https://blog.csdn.net/wteruiycbqqvwt/article/details/90299610)

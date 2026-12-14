//! 抖音平台适配器（收编现有直连 WS + 浏览器扩展桥）。

use std::future::Future;
use std::pin::Pin;

use tokio::sync::mpsc;

use crate::danmaku::DanmakuHandle;
use crate::protocol::{AssistantEvent, PlatformKind};

use super::{PlatformAdapter, RoomTarget};

#[allow(dead_code)]
pub struct DouyinAdapter {
    pub handle: Option<DanmakuHandle>,
}

impl PlatformAdapter for DouyinAdapter {
    fn platform(&self) -> PlatformKind {
        PlatformKind::Douyin
    }

    fn connect<'a>(
        &'a mut self,
        _target: RoomTarget,
        _tx: mpsc::Sender<AssistantEvent>,
    ) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>> {
        Box::pin(async { Ok(()) })
    }

    fn disconnect<'a>(&'a mut self) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>> {
        Box::pin(async move {
            if let Some(h) = &self.handle {
                h.stop().await;
            }
        })
    }
}

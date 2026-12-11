export const enErrors = {
	websocketDisconnected: "The WebSocket connection was lost.",
	missingAttachment: "Pending attachment data is missing.",
	missingIncoming: "Incoming file data is missing.",
	recoveryChanged: "The file changed during recovery. Retrying.",
	websocketTimeout: "The WebSocket connection timed out.",
	missingCrdt: "Local CRDT state for the conflicting note is missing.",
	syncFailed: "Sync failed.",
	serverUnavailable: "Could not connect to the sync server.",
	accessDenied: "Check your authentication and device permissions.",
	documentDeleted: "The requested file has been deleted.",
	apiFailed: "Sync API error ({{status}})",
} as const;

export const jaErrors = {
	websocketDisconnected: "WebSocket が切断されました",
	missingAttachment: "未送信の添付データがありません",
	missingIncoming: "受信中のファイルデータがありません",
	recoveryChanged: "受信回復中にファイルが変更されました。再試行します",
	websocketTimeout: "WebSocket 接続がタイムアウトしました",
	missingCrdt: "競合ノートのローカル CRDT 状態がありません",
	syncFailed: "同期処理に失敗しました",
	serverUnavailable: "同期サーバーに接続できません",
	accessDenied: "認証または端末の許可を確認してください",
	documentDeleted: "対象ファイルは削除されています",
	apiFailed: "同期 API エラー ({{status}})",
} as const satisfies Record<keyof typeof enErrors, string>;

export const koErrors = {
	websocketDisconnected: "WebSocket 연결이 끊어졌습니다.",
	missingAttachment: "전송 대기 중인 첨부 파일 데이터가 없습니다.",
	missingIncoming: "수신 중인 파일 데이터가 없습니다.",
	recoveryChanged: "복구 중 파일 내용이 변경되었습니다. 다시 시도합니다.",
	websocketTimeout: "WebSocket 연결 시간이 초과되었습니다.",
	missingCrdt: "충돌하는 노트의 로컬 CRDT 상태가 없습니다.",
	syncFailed: "동기화에 실패했습니다.",
	serverUnavailable: "동기화 서버에 연결할 수 없습니다.",
	accessDenied: "인증 또는 기기 권한을 확인하십시오.",
	documentDeleted: "요청한 파일은 삭제되었습니다.",
	apiFailed: "동기화 API 오류 ({{status}})",
} as const satisfies Record<keyof typeof enErrors, string>;

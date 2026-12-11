export const enSync = {
	moveRejected: "Move rejected: path changed or destination occupied",
	editPreserved: "Concurrent edit preserved before deletion",
	contentPreserved: "Concurrent contents preserved as conflict copy",
	conflictPreserved: "Conflicting content was preserved under a different name.",
	deletedRecovered:
		"Incoming content that conflicted with a deletion was preserved in a recovery copy.",
	interruptedRecovered: "Content changed during the interruption was preserved in a recovery copy.",
	conflictReceived: "A conflict file was synced.",
} as const;

export const jaSync = {
	moveRejected: "パスが変更されたか移動先が使用中のため、移動できませんでした",
	editPreserved: "同時に編集された内容を削除前に保護しました",
	contentPreserved: "同時に変更された内容を競合コピーとして保護しました",
	conflictPreserved: "競合内容を別名で保護しました",
	deletedRecovered: "削除と競合した受信内容を復旧コピーへ保護しました",
	interruptedRecovered: "中断中に変更された内容を復旧コピーへ保護しました",
	conflictReceived: "競合ファイルを同期しました",
} as const satisfies Record<keyof typeof enSync, string>;

export const koSync = {
	moveRejected: "이동할 수 없습니다: 경로가 변경되었거나 대상 위치가 사용 중입니다.",
	editPreserved: "동시에 편집된 내용을 삭제 전에 보존했습니다.",
	contentPreserved: "동시에 변경된 내용을 충돌 사본으로 보존했습니다.",
	conflictPreserved: "충돌한 내용을 다른 이름으로 보존했습니다.",
	deletedRecovered: "삭제와 충돌한 수신 내용을 복구 사본으로 보존했습니다.",
	interruptedRecovered: "중단된 동안 변경된 내용을 복구 사본으로 보존했습니다.",
	conflictReceived: "충돌 파일을 동기화했습니다.",
} as const satisfies Record<keyof typeof enSync, string>;

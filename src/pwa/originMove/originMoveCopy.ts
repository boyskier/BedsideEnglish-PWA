// PWA-ONLY origin move copy. English experiences get English; the Korean-only CPX surface gets Korean.
import type { MoveLanguage } from './originMoveProtocol'

export const NEW_ADDRESS_LABEL = 'bedsideenglish.com'
export const OLD_ADDRESS_LABEL = 'bedsideenglish.github.io'

const en = {
  // Banner on the old address
  bannerTitle: 'Bedside English has moved to bedsideenglish.com',
  bannerBody: 'Move your practice history in one tap. It goes straight from this browser to the new address.',
  bannerAction: 'Move my data',
  bannerDismiss: 'Dismiss',
  bannerMovedTitle: 'Your data is at bedsideenglish.com now',
  bannerMovedBody: 'Please use the new address from now on.',
  bannerMovedAction: 'Open',

  // Sender (old address)
  sendTitle: 'Move to bedsideenglish.com',
  sendBody: 'Bedside English now lives at bedsideenglish.com. Your practice history, saved recordings, settings and API key are stored only in this browser, so move them across once. Nothing is uploaded to a server: this browser hands them straight to the new address.',
  sendAction: 'Move my data',
  sendRetry: 'Try again',
  sendConnecting: 'Opening the new address and preparing your data… Keep both tabs open.',
  sendDelivered: 'Almost done. Finish in the new tab.',
  sendDone: 'Moved {sessions} sessions and {audio} recordings. From now on, please use bedsideenglish.com.',
  sendOpenNew: 'Open bedsideenglish.com',
  sendInstalledHint: 'If you added the app to your Home Screen, add bedsideenglish.com too, then remove the old icon.',
  sendPopupBlocked: 'Your browser blocked the new tab. Allow pop-ups for this site and try again, or use a backup file below.',
  sendNoConnection: 'The new address is not responding. Keep waiting, or use a backup file below.',
  sendClosed: 'The new tab was closed before the move finished. Nothing was changed. Try again.',
  sendFailed: 'The move did not finish. Nothing here was changed. Try again, or use a backup file below.',
  sendDeclined: 'You kept the history that was already at the new address. Nothing was moved.',
  fallbackTitle: 'Or move with a backup file',
  fallbackSteps: [
    'Back up here (you choose a password).',
    'Open bedsideenglish.com › “Bring your practice history” › Restore a backup file.',
  ],
  fallbackAction: 'Back up to a file',
  backToApp: 'Back to the app',

  // Receiver (new address)
  receiveWaiting: 'Receiving your data from the old address…',
  receiveConfirmTitle: 'Replace the history in this browser?',
  receiveConfirmBody: 'bedsideenglish.com already has {existing} sessions in this browser. Replace them with {incoming} sessions from the old address?',
  receiveReplace: 'Replace',
  receiveKeep: 'Keep current',
  receiveApplying: 'Saving your history…',
  receiveDoneTitle: 'All set!',
  receiveDone: '{sessions} sessions and {audio} recordings moved to bedsideenglish.com.',
  receiveOpenApp: 'Open Bedside English',
  receiveInstallHint: 'Using the Home Screen app? Add this new address to your Home Screen too.',
  receiveDeclined: 'Kept your current history. Nothing was moved.',
  receiveFailed: 'Could not save the data. What was here before is unchanged. Close this tab and try again from the old tab, or use a backup file.',
  receiveTimeout: 'No data arrived. Go back to the old tab and try again.',

  // Arrival help (new address)
  arriveTitle: 'Bring your practice history',
  arriveBody: 'Used Bedside English at bedsideenglish.github.io? Your history is still stored there, in that browser.',
  arriveAutoTitle: 'Move automatically',
  arriveAutoBody: 'Tap below in the same browser you used before. The old address opens for a moment, sends your history here, and closes.',
  arriveAutoAction: 'Bring my history',
  pullPopupBlocked: 'Your browser blocked the old address from opening. Allow pop-ups for bedsideenglish.com and try again, or restore a backup file.',
  pullClosed: 'The old address closed before sending anything. Nothing was changed. Try again.',
  pullFailed: 'Could not save the data. What was here before is unchanged. Try again, or restore a backup file.',
  pullTimeout: 'No data arrived from the old address. Try again, or restore a backup file.',
  receiveEmpty: 'No practice history was found at the old address in this browser. If you used another browser or phone, open bedsideenglish.com there and try again.',

  // Old address, opened by the new address (pull)
  giveTitle: 'Sending your history to bedsideenglish.com',
  giveConnecting: 'Sending… Keep this tab open for a moment.',
  giveDone: 'Sent {sessions} sessions and {audio} recordings. You can close this tab.',
  giveEmpty: 'Nothing is stored here to move. You can close this tab.',

  // Old address after the switch: the app itself is gone from here
  cutoverSkip: 'Go to bedsideenglish.com without my data',
  arriveFileTitle: 'Restore a backup file',
  arriveFileBody: 'Have a .bsebackup file? Restore it here with its password.',
  arriveFileAction: 'Choose backup file',
  arriveSkip: 'Not now',

  // Onboarding notice (new address)
  noticeText: 'Used the old address (bedsideenglish.github.io)?',
  noticeAction: 'Bring your practice history',
}

export type MoveCopy = typeof en

const ko: MoveCopy = {
  bannerTitle: 'Bedside English가 bedsideenglish.com으로 이사했어요',
  bannerBody: '버튼 한 번이면 연습 기록이 이 브라우저에서 새 주소로 바로 옮겨져요.',
  bannerAction: '내 기록 옮기기',
  bannerDismiss: '닫기',
  bannerMovedTitle: '기록이 bedsideenglish.com으로 옮겨졌어요',
  bannerMovedBody: '앞으로는 새 주소를 이용해 주세요.',
  bannerMovedAction: '열기',

  sendTitle: 'bedsideenglish.com으로 옮기기',
  sendBody: 'Bedside English가 bedsideenglish.com으로 이사했어요. 연습 기록·녹음·설정·API 키는 이 브라우저에만 저장되어 있어서 한 번 옮겨 주셔야 해요. 서버로 올라가지 않고, 이 브라우저가 새 주소로 바로 넘겨줍니다.',
  sendAction: '내 기록 옮기기',
  sendRetry: '다시 시도',
  sendConnecting: '새 주소를 열고 기록을 준비하고 있어요… 두 탭 모두 열어 두세요.',
  sendDelivered: '거의 끝났어요. 새 탭에서 마무리해 주세요.',
  sendDone: '연습 {sessions}개와 녹음 {audio}개를 옮겼어요. 앞으로는 bedsideenglish.com을 이용해 주세요.',
  sendOpenNew: 'bedsideenglish.com 열기',
  sendInstalledHint: '홈 화면에 앱을 추가해 두셨다면 bedsideenglish.com도 추가하고, 예전 아이콘은 지워 주세요.',
  sendPopupBlocked: '브라우저가 새 탭을 막았어요. 이 사이트의 팝업을 허용하고 다시 시도하거나, 아래 백업 파일로 옮겨 주세요.',
  sendNoConnection: '새 주소가 응답하지 않아요. 조금 더 기다리거나 아래 백업 파일로 옮겨 주세요.',
  sendClosed: '옮기기가 끝나기 전에 새 탭이 닫혔어요. 바뀐 건 없어요. 다시 시도해 주세요.',
  sendFailed: '옮기기를 마치지 못했어요. 여기 기록은 그대로예요. 다시 시도하거나 아래 백업 파일로 옮겨 주세요.',
  sendDeclined: '새 주소에 있던 기록을 그대로 두셨어요. 옮긴 건 없어요.',
  fallbackTitle: '또는 백업 파일로 옮기기',
  fallbackSteps: [
    '여기서 백업하세요 (비밀번호를 정해요).',
    'bedsideenglish.com › ‘이전 기록 가져오기’ › 백업 파일 복원에서 그 파일을 고르세요.',
  ],
  fallbackAction: '백업 파일 만들기',
  backToApp: '앱으로 돌아가기',

  receiveWaiting: '예전 주소에서 기록을 받고 있어요…',
  receiveConfirmTitle: '이 브라우저의 기록을 바꿀까요?',
  receiveConfirmBody: '이 브라우저의 bedsideenglish.com에 이미 연습 {existing}개가 있어요. 예전 주소의 연습 {incoming}개로 바꿀까요?',
  receiveReplace: '바꾸기',
  receiveKeep: '지금 기록 유지',
  receiveApplying: '기록을 저장하고 있어요…',
  receiveDoneTitle: '다 옮겼어요!',
  receiveDone: '연습 {sessions}개와 녹음 {audio}개를 bedsideenglish.com으로 옮겼어요.',
  receiveOpenApp: 'Bedside English 열기',
  receiveInstallHint: '홈 화면 앱으로 쓰셨다면 이 새 주소도 홈 화면에 추가해 주세요.',
  receiveDeclined: '지금 기록을 그대로 두었어요. 옮긴 건 없어요.',
  receiveFailed: '기록을 저장하지 못했어요. 원래 있던 기록은 그대로예요. 이 탭을 닫고 예전 탭에서 다시 시도하거나 백업 파일을 이용해 주세요.',
  receiveTimeout: '기록이 도착하지 않았어요. 예전 탭으로 돌아가 다시 시도해 주세요.',

  arriveTitle: '이전 기록 가져오기',
  arriveBody: 'bedsideenglish.github.io에서 쓰셨나요? 기록은 아직 그 브라우저의 예전 주소에 저장되어 있어요.',
  arriveAutoTitle: '자동으로 옮기기',
  arriveAutoBody: '예전에 쓰던 그 브라우저에서 아래 버튼을 누르세요. 예전 주소가 잠깐 열려 기록을 보내고 닫혀요.',
  arriveAutoAction: '예전 기록 불러오기',
  pullPopupBlocked: '브라우저가 예전 주소 창을 막았어요. bedsideenglish.com의 팝업을 허용하고 다시 시도하거나, 백업 파일로 복원해 주세요.',
  pullClosed: '예전 주소 창이 기록을 보내기 전에 닫혔어요. 바뀐 건 없어요. 다시 시도해 주세요.',
  pullFailed: '기록을 저장하지 못했어요. 원래 있던 기록은 그대로예요. 다시 시도하거나 백업 파일로 복원해 주세요.',
  pullTimeout: '예전 주소에서 기록이 오지 않았어요. 다시 시도하거나 백업 파일로 복원해 주세요.',
  receiveEmpty: '이 브라우저의 예전 주소에는 저장된 연습 기록이 없어요. 다른 브라우저나 폰에서 쓰셨다면 거기서 bedsideenglish.com을 열고 다시 시도해 주세요.',

  giveTitle: 'bedsideenglish.com으로 기록 보내는 중',
  giveConnecting: '보내는 중이에요… 잠시만 이 탭을 열어 두세요.',
  giveDone: '연습 {sessions}개와 녹음 {audio}개를 보냈어요. 이 탭은 닫으셔도 돼요.',
  giveEmpty: '여기에는 옮길 기록이 없어요. 이 탭은 닫으셔도 돼요.',

  cutoverSkip: '기록 없이 새 주소로 가기',
  arriveFileTitle: '백업 파일 복원',
  arriveFileBody: '.bsebackup 파일이 있다면 비밀번호와 함께 여기서 복원하세요.',
  arriveFileAction: '백업 파일 고르기',
  arriveSkip: '나중에',

  noticeText: '예전 주소(bedsideenglish.github.io)에서 쓰셨나요?',
  noticeAction: '이전 기록 가져오기',
}

export const MOVE_COPY: Readonly<Record<MoveLanguage, MoveCopy>> = { en, ko }

export function fillCounts(template: string, values: Record<string, number>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? String(values[k]) : m))
}

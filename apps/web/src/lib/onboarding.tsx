const key = (userId: string) => `mindcore.onboarding.${userId}`;

/** Kullanıcı kurulum rehberini bitirdi ya da atladı mı (yalnızca bu tarayıcıda). */
export function onboardingDismissed(userId: string): boolean {
  try {
    return localStorage.getItem(key(userId)) === "done";
  } catch {
    return false;
  }
}

export function dismissOnboarding(userId: string) {
  try {
    localStorage.setItem(key(userId), "done");
  } catch {
    /* yoksay */
  }
}

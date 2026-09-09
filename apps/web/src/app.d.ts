declare global {
  namespace App {
    interface Platform {
      env?: {
        PUBLIC_API_BASE?: string;
      };
    }
  }
}

export {};

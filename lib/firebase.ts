import { initializeApp, getApps, getApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getAnalytics, isSupported } from "firebase/analytics";

const firebaseConfig = {
    apiKey: "AIzaSyDnqN2uCJF4hqi0dRJS6IrT7P7j0aqEJLc",
    authDomain: "gym-ai-coach-f7d17.firebaseapp.com",
    projectId: "gym-ai-coach-f7d17",
    storageBucket: "gym-ai-coach-f7d17.firebasestorage.app",
    messagingSenderId: "27411883749",
    appId: "1:27411883749:web:c3b0da000afd800b72d60c",
    measurementId: "G-K70NXHYXBN"
  };
// Initialize Firebase (Prevents multiple initializations)
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Handle Analytics (Only runs in browser and if supported)
if (typeof window !== "undefined") {
  isSupported().then((supported) => {
    if (supported) getAnalytics(app);
  });
}

export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
export const db = getFirestore(app);
export const storage = getStorage(app);
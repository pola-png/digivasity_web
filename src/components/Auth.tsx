import React, { useState } from 'react';
import { 
  auth, 
  googleProvider,
  db,
  handleFirestoreError,
  OperationType
} from '../lib/firebase';
import { 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword, 
  signInWithPopup, 
  sendEmailVerification, 
  updateProfile,
  signOut,
  applyActionCode,
  sendPasswordResetEmail,
  confirmPasswordReset
} from 'firebase/auth';
import {
  doc,
  getDoc,
  setDoc,
  serverTimestamp,
  arrayUnion
} from 'firebase/firestore';

// Helper to safely save user profile to Firestore without overwriting custom roles (like admin)
const saveUserToDb = async (user: any, additionalData?: { fullName?: string; whatsapp?: string }) => {
  if (!user) return;
  const userDocRef = doc(db, 'users', user.uid);
  try {
    const userDocSnap = await getDoc(userDocRef);
    const existingData = userDocSnap.exists() ? userDocSnap.data() : null;

    // Define list of system admin emails
    const adminEmails = [
      'ubyytech2023@gmail.com',
      'olamilekanobetter@gmail.com',
      'ezekielxap@gmail.com',
      'info@digiskiskillsconsult.com',
      'ubong.udoka@digiskillsconsult.com',
      'ubongp.udoka@gmail.com'
    ];

    const isDbAdmin = existingData?.role === 'admin' || existingData?.admin === true || existingData?.admi === true;
    const isEmailAdmin = user.email ? adminEmails.map(e => e.toLowerCase()).includes(user.email.toLowerCase()) : false;
    const finalRole = isDbAdmin ? 'admin' : (existingData?.role || (isEmailAdmin ? 'admin' : 'user'));
    const isAdminField = isDbAdmin || (existingData?.admin !== undefined ? existingData.admin : (finalRole === 'admin'));

    const nowISO = new Date().toISOString();
    const todayStr = nowISO.split('T')[0];

    const userData: any = {
      uid: user.uid,
      email: user.email || '',
      displayName: additionalData?.fullName || user.displayName || existingData?.displayName || '',
      fullName: additionalData?.fullName || existingData?.fullName || user.displayName || '',
      whatsapp: additionalData?.whatsapp || existingData?.whatsapp || '',
      role: finalRole,
      admin: isAdminField,
      admi: isAdminField,
      updatedAt: serverTimestamp(),
    };

    if (!existingData) {
      userData.createdAt = nowISO;
      userData.credits = 5;
      userData.lastCreditRefresh = todayStr;
      userData.pushPreferences = {
        marketing: true,
        transactional: true
      };
      userData.pushTokens = [];
      userData.subscription = {
        expiresAt: null,
        type: "none"
      };
    } else {
      // Ensure existing users preserve their credentials and other settings but have defaults filled if missing
      if (existingData.createdAt === undefined) userData.createdAt = nowISO;
      if (existingData.credits === undefined) userData.credits = 5;
      if (existingData.lastCreditRefresh === undefined) userData.lastCreditRefresh = todayStr;
      if (existingData.pushPreferences === undefined) {
        userData.pushPreferences = {
          marketing: true,
          transactional: true
        };
      }
      if (existingData.pushTokens === undefined) {
        userData.pushTokens = [];
      }
      if (existingData.subscription === undefined) {
        userData.subscription = {
          expiresAt: null,
          type: "none"
        };
      }
    }

    await setDoc(userDocRef, userData, { merge: true });
    console.log("User successfully saved/updated in users under db:", user.uid);
  } catch (err) {
    console.error("Error saving user profile to users collection:", err);
    handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}`);
  }
};
import { 
  Mail, 
  Lock, 
  User, 
  Phone, 
  ArrowRight, 
  Loader2, 
  Globe,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  Eye,
  EyeOff
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { cn } from '../lib/utils';

interface AuthProps {
  onSuccess: () => void;
  onBack?: () => void;
  initialMode?: 'login' | 'register' | 'verify' | 'forgot' | 'reset-password';
}

// Module-level cache to track action codes and prevent double verification attempts due to StrictMode or multiple mounts.
const processedActionCodes = new Set<string>();

export const Auth: React.FC<AuthProps> = ({ onSuccess, onBack, initialMode = 'login' }) => {
  const [mode, setMode] = useState<'login' | 'register' | 'verify' | 'forgot' | 'reset-password'>(initialMode);
  const [emailLoading, setEmailLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [resendStatus, setResendStatus] = useState<string | null>(null);
  
  React.useEffect(() => {
    // Check if we have email verification parameters in the URL
    const urlParams = new URLSearchParams(window.location.search);
    const oobCode = urlParams.get('oobCode');
    const actionMode = urlParams.get('mode');

    if (actionMode === 'verifyEmail' && oobCode) {
      if (processedActionCodes.has(oobCode)) {
        // Already processed or in progress, avoid double-invocation
        return;
      }
      processedActionCodes.add(oobCode);

      // Clear query params from browser address bar immediately for a clean URL and to prevent dual triggering
      const newUrl = window.location.origin + window.location.pathname;
      window.history.replaceState({}, document.title, newUrl);

      const verifyEmailWithCode = async () => {
        setVerifyLoading(true);
        setError(null);
        setResendStatus(null);
        try {
          await applyActionCode(auth, oobCode);
          setResendStatus("Congratulations! Your email has been verified successfully. You can now sign in.");
          setMode('login');
          
          if (auth.currentUser) {
            await auth.currentUser.reload();
            if (auth.currentUser.emailVerified) {
              onSuccess();
            }
          }
        } catch (err: any) {
          console.error("Action code verification failed:", err);
          setError("This verification link is invalid, expired, or has already been used. Please try requesting a new link.");
        } finally {
          setVerifyLoading(false);
        }
      };
      verifyEmailWithCode();
    } else if (actionMode === 'resetPassword' && oobCode) {
      if (processedActionCodes.has(oobCode)) {
        return;
      }
      processedActionCodes.add(oobCode);

      // Set reset code and mode to 'reset-password'
      setResetCode(oobCode);
      setMode('reset-password');

      // Clear query params from browser address bar immediately
      const newUrl = window.location.origin + window.location.pathname;
      window.history.replaceState({}, document.title, newUrl);
    } else if (auth.currentUser && !auth.currentUser.emailVerified) {
      setMode('verify');
    }
  }, [onSuccess]);

  const [formData, setFormData] = useState({
    fullName: '',
    whatsapp: '',
    email: '',
    password: ''
  });
  const [forgotEmail, setForgotEmail] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetCode, setResetCode] = useState<string | null>(null);

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailLoading(true);
    setError(null);
    setResendStatus(null);

    try {
      try {
        await sendPasswordResetEmail(auth, forgotEmail, {
          url: window.location.origin,
          handleCodeInApp: false,
        });
      } catch (settingsErr) {
        console.warn("Failed sending reset link with custom action settings, falling back.", settingsErr);
        await sendPasswordResetEmail(auth, forgotEmail);
      }
      setResendStatus(`We've sent a password reset link to ${forgotEmail}. Please check your inbox.`);
    } catch (err: any) {
      console.error(err);
      const errorCode = err.code || '';
      const errorMessage = err.message || '';
      if (errorCode === 'auth/user-not-found' || errorMessage.includes('auth/user-not-found')) {
        setError("There is no account registered with this email address.");
      } else if (errorCode === 'auth/invalid-email' || errorMessage.includes('auth/invalid-email')) {
        setError("Please enter a valid email address.");
      } else {
        setError(errorMessage || "Failed to send password reset email. Please try again.");
      }
    } finally {
      setEmailLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResendStatus(null);

    if (newPassword.length < 6) {
      setError("Password must be at least 6 characters long.");
      return;
    }

    if (newPassword !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    if (!resetCode) {
      setError("No valid password reset code found. Please request a new password reset email.");
      return;
    }

    setEmailLoading(true);
    try {
      await confirmPasswordReset(auth, resetCode, newPassword);
      setResendStatus("Your password has been reset successfully! You can now login with your new password.");
      setMode('login');
      setNewPassword('');
      setConfirmPassword('');
      setResetCode(null);
    } catch (err: any) {
      console.error(err);
      const errorCode = err.code || '';
      const errorMessage = err.message || '';
      if (errorCode === 'auth/expired-action-code' || errorMessage.includes('auth/expired-action-code')) {
        setError("This reset link has expired. Please request a new password reset email.");
      } else if (errorCode === 'auth/invalid-action-code' || errorMessage.includes('auth/invalid-action-code')) {
        setError("This reset link is invalid or has already been used. Please request a new password reset email.");
      } else if (errorCode === 'auth/user-not-found') {
        setError("User associated with this reset code was not found.");
      } else if (errorCode === 'auth/weak-password') {
        setError("The new password is too weak. Please choose a stronger password.");
      } else {
        setError(errorMessage || "Failed to reset password. Please try again.");
      }
    } finally {
      setEmailLoading(false);
    }
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailLoading(true);
    setError(null);

    try {
      if (mode === 'register') {
        const userCredential = await createUserWithEmailAndPassword(auth, formData.email, formData.password);
        await updateProfile(userCredential.user, {
          displayName: formData.fullName
        });

        // Save new user profile to Firestore (defaults role to 'user')
        await saveUserToDb(userCredential.user, {
          fullName: formData.fullName,
          whatsapp: formData.whatsapp
        });

        setResendStatus(null);
        try {
          await sendEmailVerification(userCredential.user, {
            url: window.location.origin,
            handleCodeInApp: false,
          });
        } catch (settingsErr) {
          console.warn("Failed to send email verification with custom ActionCodeSettings, falling back.", settingsErr);
          await sendEmailVerification(userCredential.user);
        }
        setMode('verify');
      } else {
        const userCredential = await signInWithEmailAndPassword(auth, formData.email, formData.password);
        if (!userCredential.user.emailVerified) {
          await signOut(auth);
          setMode('verify');
          setEmailLoading(false);
          return;
        }

        // Safely update user profile on sign in without overwriting existing roles
        await saveUserToDb(userCredential.user);
        onSuccess();
      }
    } catch (err: any) {
      console.error(err);
      const errorCode = err.code || '';
      const errorMessage = err.message || '';

      if (errorCode === 'auth/email-already-in-use' || errorMessage.includes('auth/email-already-in-use')) {
        setError("An account with this email already exists. Please try logging in instead.");
      } else if (
        errorCode === 'auth/invalid-credential' || 
        errorCode === 'auth/user-not-found' || 
        errorCode === 'auth/wrong-password' ||
        errorMessage.includes('auth/invalid-credential') ||
        errorMessage.includes('auth/wrong-password')
      ) {
        setError("The email or password you entered is incorrect. Please try again.");
      } else if (errorCode === 'auth/invalid-email' || errorMessage.includes('auth/invalid-email')) {
        setError("The email address is not valid. Please check and try again.");
      } else if (errorCode === 'auth/weak-password' || errorMessage.includes('auth/weak-password')) {
        setError("The password is too weak. Please use at least 6 characters.");
      } else {
        setError(errorMessage || "An unexpected error occurred. Please try again later.");
      }
    } finally {
      setEmailLoading(false);
    }
  };

  const isIframe = typeof window !== 'undefined' && window.self !== window.top;

  const handleGoogleAuth = async (e?: React.MouseEvent) => {
    e?.preventDefault();
    setGoogleLoading(true);
    setError(null);
    try {
      const result = await signInWithPopup(auth, googleProvider);
      
      // Save Google User profile to Firestore safely (preserving existing roles if any)
      await saveUserToDb(result.user);

      // Trigger verification email if user is not verified OR proactively if they are verified (as requested by user)
      if (result.user.emailVerified) {
        try {
          await sendEmailVerification(result.user, {
            url: window.location.origin,
            handleCodeInApp: false,
          });
          console.log("Verification/welcome email sent successfully to verified Google user.");
        } catch (settingsErr) {
          console.warn("Could not send verification email for verified Google user:", settingsErr);
        }
        onSuccess(); // Directly enter as they are already verified
      } else {
        setResendStatus(null);
        try {
          await sendEmailVerification(result.user, {
            url: window.location.origin,
            handleCodeInApp: false,
          });
        } catch (settingsErr) {
          console.warn("Failed to send email verification with custom ActionCodeSettings, falling back.", settingsErr);
          await sendEmailVerification(result.user);
        }
        setMode('verify');
      }
    } catch (err: any) {
      console.error("Google Auth Error:", err);
      const errorCode = err.code || '';
      const errorMessage = err.message || '';

      if (errorCode === 'auth/popup-closed-by-user' || errorMessage.includes('auth/popup-closed-by-user')) {
        setError("The sign-in popup was closed before completion. If this happens automatically, try opening the app in a new tab or check if your browser is blocking popups.");
      } else if (errorCode === 'auth/popup-blocked' || errorMessage.includes('auth/popup-blocked')) {
        setError("Sign-in popup was blocked by your browser. Please allow popups for this site in your browser settings and try again.");
      } else if (errorCode === 'auth/internal-error' || errorMessage.includes('auth/internal-error')) {
        setError("A configuration error occurred (internal-error). This often means the Auth Domain (digivasity.com) is not properly authorized in your Firebase Console. Please ensure digivasity.com is added to your 'Authorized domains' in Firebase Authentication settings.");
      } else if (errorCode === 'auth/network-request-failed' || errorMessage.includes('network-request-failed')) {
        setError("Network error occurred. Please check your internet connection and try again.");
      } else if (errorCode === 'auth/account-exists-with-different-credential' || errorMessage.includes('auth/account-exists-with-different-credential')) {
        setError("An account already exists with the same email address but different sign-in credentials.");
      } else if (errorCode === 'auth/cancelled-popup-request') {
        // Ignore
      } else {
        setError(errorMessage || "Google authentication failed. Please try again.");
      }
    } finally {
      setGoogleLoading(false);
    }
  };

  if (mode === 'verify') {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-[#2D1B14]">
        <motion.div 
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          className="max-w-md w-full bg-[#4A2C21] rounded-[40px] p-10 border border-white/10 shadow-2xl text-center"
        >
          <div className="w-20 h-20 bg-brand-orange/20 rounded-3xl flex items-center justify-center mx-auto mb-8">
            <CheckCircle2 className="text-brand-orange w-10 h-10" />
          </div>
          <h2 className="text-3xl font-black text-white mb-4">Verify Your Email</h2>
          
          <AnimatePresence mode="wait">
            {error && (
              <motion.div 
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                key="error-msg"
                className="mb-6 bg-red-500/10 border border-red-500/20 rounded-2xl p-4 flex items-center gap-3 text-red-500 text-sm font-medium text-left"
              >
                <AlertCircle size={18} className="shrink-0" />
                {error}
              </motion.div>
            )}
            {resendStatus && (
              <motion.div 
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                key="resend-success-msg"
                className="mb-6 bg-green-500/10 border border-green-500/20 rounded-2xl p-4 flex items-center gap-3 text-green-400 text-sm font-medium text-left"
              >
                <CheckCircle2 size={18} className="shrink-0 text-green-400" />
                {resendStatus}
              </motion.div>
            )}
          </AnimatePresence>

          <p className="text-white/60 mb-8 leading-relaxed">
            Check your email and verify, then log in
          </p>
          <button 
            type="button"
            onClick={async () => {
              setVerifyLoading(true);
              setResendStatus(null);
              setError(null);
              try {
                if (auth.currentUser) {
                  await auth.currentUser.reload();
                  if (auth.currentUser.emailVerified) {
                    onSuccess();
                  } else {
                    setError("Email still not verified. Please check your inbox.");
                  }
                } else {
                  setMode('login');
                }
              } catch (err: any) {
                const errorMessage = err.message || '';
                if (errorMessage.includes('too-many-requests')) {
                  setError("Too many attempts. Please try again later.");
                } else if (errorMessage.includes('network-request-failed')) {
                  setError("Network error. Please check your connection.");
                } else {
                  setError(errorMessage || "Could not verify your status. Please try again.");
                }
              } finally {
                setVerifyLoading(false);
              }
            }}
            disabled={verifyLoading || resendLoading}
            className="w-full bg-brand-orange hover:bg-brand-orange-light text-white py-4 rounded-2xl font-black text-sm transition-all shadow-lg shadow-brand-orange/20 uppercase tracking-widest flex items-center justify-center"
          >
            {verifyLoading ? <Loader2 className="animate-spin" /> : "I've Verified, Continue"}
          </button>

          <button 
            type="button"
            onClick={async () => {
              setResendLoading(true);
              setResendStatus(null);
              setError(null);
              try {
                if (auth.currentUser) {
                  try {
                    await sendEmailVerification(auth.currentUser, {
                      url: window.location.origin,
                      handleCodeInApp: false,
                    });
                  } catch (settingsErr) {
                    console.warn("Failed with custom action settings, falling back.", settingsErr);
                    await sendEmailVerification(auth.currentUser);
                  }
                  setResendStatus("A new verification link has been sent to your email!");
                } else {
                  setError("You need to sign up or sign in first to request verification.");
                }
              } catch (err: any) {
                console.error(err);
                if (err?.code === 'auth/too-many-requests' || err?.message?.includes('too-many-requests')) {
                  setError("Too many verification requests. Please check your inbox or try again in a few minutes.");
                } else {
                  setError(err?.message || "Failed to resend verification email.");
                }
              } finally {
                setResendLoading(false);
              }
            }}
            disabled={verifyLoading || resendLoading}
            className="w-full mt-4 bg-brand-orange/10 hover:bg-brand-orange/20 text-brand-orange py-4 rounded-2xl font-bold text-sm tracking-wider uppercase transition-all border border-brand-orange/20 flex items-center justify-center duration-300"
          >
            {resendLoading ? <Loader2 className="animate-spin" /> : "Resend Verification Email"}
          </button>

          <button 
            type="button"
            onClick={async () => {
              await signOut(auth);
              setMode('login');
            }}
            className="w-full mt-6 bg-white/5 hover:bg-white/10 text-white/60 hover:text-white py-4 rounded-2xl text-xs font-bold uppercase tracking-widest transition-all border border-white/5"
          >
            Sign Out / Try another account
          </button>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-[#2D1B14]">
      <motion.div 
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="max-w-md w-full"
      >
        <div className="text-center mb-10">
          <div className="flex items-center justify-center mb-6">
            <div className="w-14 h-14 bg-brand-orange rounded-2xl flex items-center justify-center shadow-xl shadow-brand-orange/20">
              <Globe className="text-white w-8 h-8" />
            </div>
          </div>
          <h1 className="text-4xl font-black text-white tracking-tight mb-2">
            {mode === 'login' ? 'WELCOME BACK' : mode === 'forgot' ? 'FORGOT PASSWORD' : mode === 'reset-password' ? 'RESET PASSWORD' : 'GET STARTED'}
          </h1>
          <p className="text-white/40 text-xs font-bold uppercase tracking-[0.2em]">
            {mode === 'login' ? 'Login to your account' : mode === 'forgot' ? 'Request a reset link' : mode === 'reset-password' ? 'Set up a new secure password' : 'Create your Digivasity account'}
          </p>
        </div>

        <div className="bg-[#4A2C21] rounded-[40px] p-8 md:p-10 border border-white/10 shadow-2xl">
          {mode === 'register' && (
            <div className="mb-6 bg-brand-orange/10 border border-brand-orange/20 rounded-2xl p-4 flex items-center gap-3 text-brand-orange text-xs font-bold uppercase tracking-wider">
              <Sparkles size={16} className="shrink-0" />
              Register to get personalized assistance
            </div>
          )}
          
          {mode === 'forgot' ? (
            <form onSubmit={handleForgotPassword} className="space-y-4">
              <AnimatePresence mode="wait">
                {error && (
                  <motion.div 
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    key="forgot-error"
                    className="bg-red-500/10 border border-red-500/20 rounded-2xl p-4 flex items-center gap-3 text-red-500 text-sm font-medium"
                  >
                    <AlertCircle size={18} className="shrink-0" />
                    {error}
                  </motion.div>
                )}
                {resendStatus && (
                  <motion.div 
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    key="forgot-success"
                    className="bg-green-500/10 border border-green-500/20 rounded-2xl p-4 flex items-center gap-3 text-green-400 text-sm font-medium"
                  >
                    <CheckCircle2 size={18} className="shrink-0 text-green-400" />
                    {resendStatus}
                  </motion.div>
                )}
              </AnimatePresence>

              <div className="space-y-1.5 flex flex-col items-start w-full">
                <label className="text-[10px] font-bold text-brand-orange uppercase tracking-widest ml-4">Email Address</label>
                <div className="relative w-full">
                  <Mail className="absolute left-5 top-1/2 -translate-y-1/2 text-white/20 w-5 h-5" />
                  <input 
                    type="email" 
                    required
                    value={forgotEmail}
                    onChange={(e) => setForgotEmail(e.target.value)}
                    placeholder="name@example.com"
                    className="w-full bg-[#2D1B14] border border-white/5 rounded-2xl py-4 pl-14 pr-6 text-white focus:outline-none focus:ring-2 focus:ring-brand-orange transition-all placeholder:text-white/10"
                  />
                </div>
              </div>

              <button 
                type="submit"
                disabled={emailLoading}
                className="w-full bg-brand-orange hover:bg-brand-orange-light text-white py-4 rounded-2xl font-black text-sm flex items-center justify-center disabled:opacity-50 transition-all shadow-lg shadow-brand-orange/20 uppercase tracking-widest mt-4"
              >
                {emailLoading ? <Loader2 className="animate-spin" /> : (
                  <>
                    Send Reset Link
                    <ArrowRight className="ml-2 w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          ) : mode === 'reset-password' ? (
            <form onSubmit={handleResetPassword} className="space-y-4">
              <AnimatePresence mode="wait">
                {error && (
                  <motion.div 
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    key="reset-error"
                    className="bg-red-500/10 border border-red-500/20 rounded-2xl p-4 flex items-center gap-3 text-red-500 text-sm font-medium"
                  >
                    <AlertCircle size={18} className="shrink-0" />
                    {error}
                  </motion.div>
                )}
                {resendStatus && (
                  <motion.div 
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    key="reset-success"
                    className="bg-green-500/10 border border-green-500/20 rounded-2xl p-4 flex items-center gap-3 text-green-400 text-sm font-medium"
                  >
                    <CheckCircle2 size={18} className="shrink-0 text-green-400" />
                    {resendStatus}
                  </motion.div>
                )}
              </AnimatePresence>

              <div className="space-y-1.5 flex flex-col items-start w-full">
                <label className="text-[10px] font-bold text-brand-orange uppercase tracking-widest ml-4">New Password</label>
                <div className="relative w-full">
                  <Lock className="absolute left-5 top-1/2 -translate-y-1/2 text-white/20 w-5 h-5" />
                  <input 
                    type={showPassword ? "text" : "password"} 
                    required
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full bg-[#2D1B14] border border-white/5 rounded-2xl py-4 pl-14 pr-14 text-white focus:outline-none focus:ring-2 focus:ring-brand-orange transition-all placeholder:text-white/10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-5 top-1/2 -translate-y-1/2 text-white/20 hover:text-white/40 transition-colors focus:outline-none"
                  >
                    {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5 flex flex-col items-start w-full">
                <label className="text-[10px] font-bold text-brand-orange uppercase tracking-widest ml-4">Confirm New Password</label>
                <div className="relative w-full">
                  <Lock className="absolute left-5 top-1/2 -translate-y-1/2 text-white/20 w-5 h-5" />
                  <input 
                    type={showPassword ? "text" : "password"} 
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full bg-[#2D1B14] border border-white/5 rounded-2xl py-4 pl-14 pr-14 text-white focus:outline-none focus:ring-2 focus:ring-brand-orange transition-all placeholder:text-white/10"
                  />
                </div>
              </div>

              <button 
                type="submit"
                disabled={emailLoading}
                className="w-full bg-brand-orange hover:bg-brand-orange-light text-white py-4 rounded-2xl font-black text-sm flex items-center justify-center disabled:opacity-50 transition-all shadow-lg shadow-brand-orange/20 uppercase tracking-widest mt-4"
              >
                {emailLoading ? <Loader2 className="animate-spin" /> : (
                  <>
                    Save New Password
                    <ArrowRight className="ml-2 w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          ) : (
            <form onSubmit={handleEmailAuth} className="space-y-4">
              <AnimatePresence mode="wait">
                {error && (
                  <motion.div 
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    key="login-error"
                    className="bg-red-500/10 border border-red-500/20 rounded-2xl p-4 flex items-center gap-3 text-red-500 text-sm font-medium"
                  >
                    <AlertCircle size={18} className="shrink-0" />
                    {error}
                  </motion.div>
                )}
                {resendStatus && (
                  <motion.div 
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    key="login-success"
                    className="bg-green-500/10 border border-green-500/20 rounded-2xl p-4 flex items-center gap-3 text-green-400 text-sm font-medium"
                  >
                    <CheckCircle2 size={18} className="shrink-0 text-green-400" />
                    {resendStatus}
                  </motion.div>
                )}
              </AnimatePresence>

              {mode === 'register' && (
                <>
                  <div className="space-y-1.5 flex flex-col items-start w-full">
                    <label className="text-[10px] font-bold text-brand-orange uppercase tracking-widest ml-4">Full Name</label>
                    <div className="relative w-full">
                      <User className="absolute left-5 top-1/2 -translate-y-1/2 text-white/20 w-5 h-5" />
                      <input 
                        type="text" 
                        required
                        value={formData.fullName}
                        onChange={(e) => setFormData({...formData, fullName: e.target.value})}
                        placeholder="John Doe"
                        className="w-full bg-[#2D1B14] border border-white/5 rounded-2xl py-4 pl-14 pr-6 text-white focus:outline-none focus:ring-2 focus:ring-brand-orange transition-all placeholder:text-white/10"
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5 flex flex-col items-start w-full">
                    <label className="text-[10px] font-bold text-brand-orange uppercase tracking-widest ml-4">WhatsApp Number</label>
                    <div className="relative w-full">
                      <Phone className="absolute left-5 top-1/2 -translate-y-1/2 text-white/20 w-5 h-5" />
                      <input 
                        type="tel" 
                        required
                        value={formData.whatsapp}
                        onChange={(e) => setFormData({...formData, whatsapp: e.target.value})}
                        placeholder="+234..."
                        className="w-full bg-[#2D1B14] border border-white/5 rounded-2xl py-4 pl-14 pr-6 text-white focus:outline-none focus:ring-2 focus:ring-brand-orange transition-all placeholder:text-white/10"
                      />
                    </div>
                  </div>
                </>
              )}

              <div className="space-y-1.5 flex flex-col items-start w-full">
                <label className="text-[10px] font-bold text-brand-orange uppercase tracking-widest ml-4">Email Address</label>
                <div className="relative w-full">
                  <Mail className="absolute left-5 top-1/2 -translate-y-1/2 text-white/20 w-5 h-5" />
                  <input 
                    type="email" 
                    required
                    value={formData.email}
                    onChange={(e) => setFormData({...formData, email: e.target.value})}
                    placeholder="name@example.com"
                    className="w-full bg-[#2D1B14] border border-white/5 rounded-2xl py-4 pl-14 pr-6 text-white focus:outline-none focus:ring-2 focus:ring-brand-orange transition-all placeholder:text-white/10"
                  />
                </div>
              </div>

              <div className="space-y-1.5 flex flex-col items-start w-full">
                <div className="flex justify-between items-center px-4 w-full">
                  <label className="text-[10px] font-bold text-brand-orange uppercase tracking-widest">Password</label>
                  {mode === 'login' && (
                    <button 
                      type="button" 
                      onClick={() => {
                        setError(null);
                        setResendStatus(null);
                        setMode('forgot');
                      }}
                      className="text-[10px] font-bold text-white/40 hover:text-brand-orange uppercase tracking-widest transition-colors focus:outline-none"
                    >
                      Forgot Password?
                    </button>
                  )}
                </div>
                <div className="relative w-full">
                  <Lock className="absolute left-5 top-1/2 -translate-y-1/2 text-white/20 w-5 h-5" />
                  <input 
                    type={showPassword ? "text" : "password"} 
                    required
                    value={formData.password}
                    onChange={(e) => setFormData({...formData, password: e.target.value})}
                    placeholder="••••••••"
                    className="w-full bg-[#2D1B14] border border-white/5 rounded-2xl py-4 pl-14 pr-14 text-white focus:outline-none focus:ring-2 focus:ring-brand-orange transition-all placeholder:text-white/10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-5 top-1/2 -translate-y-1/2 text-white/20 hover:text-white/40 transition-colors focus:outline-none"
                  >
                    {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
                  </button>
                </div>
              </div>

              <button 
                type="submit"
                disabled={emailLoading || googleLoading}
                className="w-full bg-brand-orange hover:bg-brand-orange-light text-white py-4 rounded-2xl font-black text-sm flex items-center justify-center disabled:opacity-50 transition-all shadow-lg shadow-brand-orange/20 uppercase tracking-widest mt-4"
              >
                {emailLoading ? <Loader2 className="animate-spin" /> : (
                  <>
                    {mode === 'login' ? 'Login to Dashboard' : 'Create Account'}
                    <ArrowRight className="ml-2 w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          )}

          {(mode === 'login' || mode === 'register') && (
            <>
              <div className="relative my-8">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-white/5"></div>
                </div>
                <div className="relative flex justify-center text-[10px] uppercase font-bold tracking-widest">
                  <span className="bg-[#4A2C21] px-4 text-white/20">Or continue with</span>
                </div>
              </div>

              <button 
                type="button"
                onClick={handleGoogleAuth}
                disabled={emailLoading || googleLoading}
                className="w-full bg-white/5 hover:bg-white/10 text-white py-4 rounded-2xl font-bold text-sm flex items-center justify-center transition-all border border-white/5 h-[54px]"
              >
                {googleLoading ? (
                  <Loader2 className="animate-spin mr-3 w-5 h-5" />
                ) : (
                  <img src="https://www.gstatic.com/firebasejs/ui/2.0.0/images/auth/google.svg" className="w-5 h-5 mr-3" alt="Google" />
                )}
                Google Account
              </button>

              {isIframe && (
                <div className="mt-4 p-4 rounded-2xl bg-brand-orange/10 border border-brand-orange/20 text-left">
                  <p className="text-[11px] text-white/70 leading-relaxed font-semibold">
                    ⚠️ <span className="text-brand-orange font-bold">Iframe Preview Notice:</span> Google Sign-In can loop or fail inside cross-origin iframe sandboxes due to browser security. If the login popup doesn't succeed config-wise, click below to open Digivasity in a new tab:
                  </p>
                  <a 
                    href={window.location.href} 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="mt-3 w-full bg-brand-orange/20 hover:bg-brand-orange/35 text-white py-2.5 px-4 rounded-xl text-center text-xs font-black uppercase tracking-wider transition-all border border-brand-orange/20 flex items-center justify-center gap-2"
                  >
                    Open in New Tab &rarr;
                  </a>
                </div>
              )}
            </>
          )}

          <div className="mt-8 text-center space-y-4">
            {mode === 'forgot' || mode === 'reset-password' ? (
              <button 
                type="button"
                onClick={() => {
                  setError(null);
                  setResendStatus(null);
                  setMode('login');
                }}
                className="text-white/40 hover:text-brand-orange text-xs font-bold uppercase tracking-widest transition-all block w-full"
              >
                Back to Login
              </button>
            ) : (
              <button 
                type="button"
                onClick={() => {
                  setError(null);
                  setResendStatus(null);
                  setMode(mode === 'login' ? 'register' : 'login');
                }}
                className="text-white/40 hover:text-brand-orange text-xs font-bold uppercase tracking-widest transition-all block w-full"
              >
                {mode === 'login' ? "Don't have an account? Sign Up" : "Already have an account? Login"}
              </button>
            )}
            
            {onBack && (
              <button 
                type="button"
                onClick={onBack}
                className="text-white/40 hover:text-white text-xs font-bold uppercase tracking-widest transition-all block w-full py-2 border border-white/5 rounded-xl hover:bg-white/5"
              >
                Back to Home
              </button>
            )}
          </div>
        </div>
      </motion.div>
    </div>
  );
};

// Store generic passwords in the current user's local login keychain.
// OpenSSH invokes this same executable as SSH_ASKPASS during authentication.
#include <Security/Security.h>
#include <limits.h>
#include <pwd.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
    const int ask = argc == 2;
    const char *account = ask ? getenv("MARKOV_SSH_KEYCHAIN_ACCOUNT") : argc == 3 ? argv[2] : NULL;
    if (!account || !*account) return 2;
    if (ask && !strcasestr(argv[1], "password:")) return 2;
    const int store = !ask && !strcmp(argv[1], "store");
    const int removeItem = !ask && !strcmp(argv[1], "delete");
    if (!ask && !store && !removeItem && strcmp(argv[1], "exists")) return 2;

    struct passwd *user = getpwuid(getuid());
    char path[PATH_MAX];
    if (!user || snprintf(path,sizeof(path),"%s/Library/Keychains/login.keychain-db",user->pw_dir) >= (int)sizeof(path)) return 2;
    SecKeychainRef keychain = NULL;
    OSStatus status = SecKeychainOpen(path,&keychain);
    if (status != errSecSuccess) return 1;
    const char service[] = "Markov-project-ssh";
    SecKeychainItemRef item = NULL;
    UInt32 length = 0;
    void *data = NULL;
    status = SecKeychainFindGenericPassword(keychain,sizeof(service)-1,service,
        (UInt32)strlen(account),account,ask ? &length : NULL,ask ? &data : NULL,&item);
    if (store && (status == errSecSuccess || status == errSecItemNotFound)) {
        unsigned char secret[16385];
        size_t n = fread(secret,1,sizeof(secret),stdin);
        if (n == 0 || n == sizeof(secret) || ferror(stdin)) status = errSecParam;
        else if (item) status = SecKeychainItemModifyAttributesAndData(item,NULL,(UInt32)n,secret);
        else status = SecKeychainAddGenericPassword(keychain,sizeof(service)-1,service,
            (UInt32)strlen(account),account,(UInt32)n,secret,NULL);
        memset_s(secret,sizeof(secret),0,sizeof(secret));
    } else if (removeItem && status == errSecSuccess) {
        status = SecKeychainItemDelete(item);
    } else if (ask && status == errSecSuccess) {
        if (fwrite(data,1,length,stdout) != length || putchar('\n') == EOF) status = errSecIO;
        SecKeychainItemFreeContent(NULL,data);
    }
    if (item) CFRelease(item);
    CFRelease(keychain);
    if (status != errSecSuccess && status != errSecItemNotFound)
        fprintf(stderr,"macOS Keychain OSStatus %d\n",(int)status);
    return status == errSecSuccess ? 0 : status == errSecItemNotFound ? 3 : 1;
}

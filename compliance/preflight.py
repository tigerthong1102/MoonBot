"""Check the separate post-build review before signing or uploading anything."""
import sys
from artifact import release_review
from guard import ROOT, git, require

if __name__ == '__main__':
    desktop = sys.argv[1:2] == ['desktop']
    require(len(sys.argv) == (3 if desktop else 2), 'Expected a product and a target for desktop')
    require(not git(ROOT,'status','--porcelain','--untracked-files=normal'), 'Dirty checkout')
    head = git(ROOT,'rev-parse','HEAD').decode().strip()
    if desktop:
        release_review('desktop', head, sys.argv[2], 'sign')
    else:
        release_review(sys.argv[1],head)
